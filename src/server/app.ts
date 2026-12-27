import { existsSync } from 'node:fs';
import { getConnInfo } from '@hono/node-server/conninfo';
import { serveStatic } from '@hono/node-server/serve-static';
import type { Context } from 'hono';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { OAuthOptions } from './auth/github-oauth.ts';
import { authOptionsFromEnv, createAuth } from './auth/github-oauth.ts';
import { createOidcVerifier } from './auth/oidc.ts';
import { env } from './config.ts';
import type { Deps } from './deps.ts';
import { ApiError } from './errors.ts';
import { analyzeSuccessProps, Collector } from './metrics/collector.ts';
import { ipHash, TokenBucketLimiter } from './ratelimit.ts';
import { createAdminRoutes, runRollup } from './routes/admin.ts';
import type { AnalyzeTrace } from './routes/analyze.ts';
import { analyzeUrl, loadReport } from './routes/analyze.ts';
import { renderBadge } from './routes/badge.ts';
import { maybeCompare } from './routes/compare.ts';
import type { ScanInfo } from './routes/repo.ts';
import { getSnapshot, nextPage, scanSuccessProps, startScan } from './routes/repo.ts';
import { getPublicStats, refreshPublicStats } from './routes/stats.ts';
import { after } from './util.ts';

const WEB_DIR = 'dist/web';
const MAX_EV_BYTES = 32 * 1024;
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: https://avatars.githubusercontent.com",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

/**
 * Client IP: the right-most X-Forwarded-For entry (appended by Google's front end on Cloud Run).
 * Left-most entries are client-controlled and never trusted for limiting.
 */
export function clientIp(c: Context): string {
  const xff = c.req.header('x-forwarded-for');
  if (xff) {
    const last = xff.split(',').at(-1)?.trim();
    if (last) return last;
  }
  try {
    return getConnInfo(c).remote.address ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

export interface AppOptions {
  auth?: OAuthOptions;
  /** Verifies Cloud Scheduler OIDC tokens (injectable for tests). */
  oidc?: (token: string) => Promise<boolean>;
  /** Directory holding the built admin SPA (served only to admins). */
  adminDir?: string;
}

export function createApp(deps: Deps, options: AppOptions = {}): Hono {
  const app = new Hono();
  const auth = createAuth(deps, options.auth ?? authOptionsFromEnv());
  const oidc =
    options.oidc ?? createOidcVerifier({ audience: env.oidcAudiences, email: env.schedulerSa });
  const adminDir = options.adminDir ?? 'dist/admin';
  const general = new TokenBucketLimiter(120, 60_000, deps.now);
  const analyses = new TokenBucketLimiter(30, 600_000, deps.now);
  const scans = new TokenBucketLimiter(6, 600_000, deps.now);
  // Anti-gaming: one client (ip-hash, memory only) contributes at most 5 reports/day to public aggregates.
  const dailyStats = new Map<string, { day: string; n: number }>();
  const withinStatsCap = (key: string): boolean => {
    const day = new Date(deps.now()).toISOString().slice(0, 10);
    const cur = dailyStats.get(key);
    if (!cur || cur.day !== day) {
      if (dailyStats.size > 50_000) dailyStats.clear();
      dailyStats.set(key, { day, n: 1 });
      return true;
    }
    cur.n++;
    return cur.n <= 5;
  };
  const who = (c: Context) => ipHash(clientIp(c), deps.now(), env.ipHashPepper);

  app.use('*', async (c, next) => {
    await next();
    c.header('Content-Security-Policy', CSP);
    c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    c.header('X-Frame-Options', 'DENY');
    c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    // Hashed build assets are immutable; HTML and API responses are never cached by shared caches.
    if (c.req.path.startsWith('/assets/'))
      c.header('Cache-Control', 'public, max-age=31536000, immutable');
    else if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-cache');
  });

  // After the custom-domain move, send browsers on the old *.run.app address to the canonical domain.
  // API, auth, internal (Scheduler), health and the badge image stay served on both hosts.
  app.use('*', async (c, next) => {
    const canonical = env.publicUrl ? new URL(env.publicUrl) : undefined;
    const host = new URL(c.req.url).hostname;
    const p = c.req.path;
    if (
      canonical &&
      host.endsWith('.run.app') &&
      host !== canonical.hostname &&
      (c.req.method === 'GET' || c.req.method === 'HEAD') &&
      !/^\/(api|auth|internal|health|healthz|badge\.svg)(\/|$|\.)/.test(p)
    ) {
      return c.redirect(`${canonical.origin}${p}${new URL(c.req.url).search}`, 301);
    }
    await next();
  });

  // Request bodies on the API are tiny JSON; cap them early (the telemetry route enforces its own 32 KB).
  app.use(
    '/api/*',
    bodyLimit({
      maxSize: 64 * 1024,
      onError: (c) =>
        c.json({ error: { code: 'INVALID_EVENTS', message: 'Payload too large.' } }, 413),
    }),
  );

  // Trusted synthetic traffic (smoke tests, load tests, E2E: carries the secret header) skips per-client limits.
  const trusted = (c: Context) => deps.metrics.isSynthetic(c.req.raw.headers);

  app.use('/api/*', async (c, next) => {
    if (trusted(c)) return next();
    const r = general.take(who(c));
    if (!r.ok)
      throw new ApiError('RATE_LIMITED', 'Too many requests. Slow down a little.', r.retryAfterSec);
    await next();
  });

  app.onError((err, c) => {
    if (err instanceof ApiError) {
      if (err.retryAfter) c.header('Retry-After', String(err.retryAfter));
      return c.json(err.toBody(), err.status);
    }
    console.error('unhandled', err instanceof Error ? err.message : 'unknown error'); // never log stacks/secrets
    return c.json(
      { error: { code: 'UPSTREAM_ERROR', message: 'Something went wrong. Please try again.' } },
      500,
    );
  });

  // NOTE: Cloud Run's front end reserves /healthz (returns its own 404), so use /health there; /healthz works locally.
  app.get('/health', (c) => c.json({ ok: true }));
  app.get('/healthz', (c) => c.json({ ok: true }));

  app.post('/api/analyze', async (c) => {
    const synthetic = deps.metrics.isSynthetic(c.req.raw.headers);
    const source = deps.metrics.sourceOf(c.req.raw.headers);
    const r = trusted(c) ? ({ ok: true } as const) : analyses.take(who(c));
    if (!r.ok) {
      after(() => deps.metrics.emit('rate_limited', { scope: 'analyze' }, { synthetic, source }));
      throw new ApiError(
        'RATE_LIMITED',
        'Analysis limit reached. Try again in a few minutes.',
        r.retryAfterSec,
      );
    }
    const col = new Collector();
    try {
      const body: unknown = await c.req.json().catch(() => ({}));
      const trace: AnalyzeTrace = {};
      const result = await analyzeUrl(deps, body, col, trace);
      const withinCap = result.cached ? true : withinStatsCap(who(c));
      const response = c.json(result);
      // Metrics are emitted after the response is built (never on the user's critical path).
      after(() => {
        const m = deps.metrics;
        m.emit(
          'api_analyze',
          {
            owner: result.pr.owner,
            repo: result.pr.repo,
            pr_number: result.pr.number,
            ...col.stages,
            total_ms: col.totalMs(),
            cache_hit: result.cached,
            stale: result.stale ?? false,
            github_rate_remaining: deps.state.githubRemaining ?? null,
            files: result.report.stats.files,
            partial: result.report.partial,
            checks_fired: result.report.checksFired,
          },
          { report_id: result.id, synthetic, source },
        );
        // Reviewer comparison runs off the user path; failures are swallowed.
        if (trace.stored && trace.meta)
          void maybeCompare(deps, trace.stored, trace.meta, trace.commentCount ?? 0).catch(
            () => {},
          );
        m.emit('analyze_success', analyzeSuccessProps(result.report, result.cached, withinCap), {
          report_id: result.id,
          synthetic,
          source,
        });
      });
      return response;
    } catch (e) {
      after(() => {
        const code = e instanceof ApiError ? e.code : 'UPSTREAM_ERROR';
        deps.metrics.emit(
          'analyze_error',
          {
            error_code: code,
            http_status: e instanceof ApiError ? e.status : 500,
            stage: Object.keys(col.stages).at(-1) ?? 'validate',
            total_ms: col.totalMs(),
          },
          { synthetic, source },
        );
      });
      throw e;
    }
  });

  // Telemetry ingest: cheap validation, 204 immediately; rows go to the in-process buffer (no I/O here).
  app.post('/api/ev', async (c) => {
    const declared = Number(c.req.header('content-length') ?? 0);
    if (declared > MAX_EV_BYTES) throw new ApiError('INVALID_EVENTS', 'Payload too large.');
    const text = await c.req.text();
    if (text.length > MAX_EV_BYTES) throw new ApiError('INVALID_EVENTS', 'Payload too large.');
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new ApiError('INVALID_EVENTS', 'Invalid JSON.');
    }
    const status = deps.metrics.ingest(body, {
      ua: c.req.header('user-agent'),
      synthetic: deps.metrics.isSynthetic(c.req.raw.headers),
      source: deps.metrics.sourceOf(c.req.raw.headers),
    });
    if (status === 400) throw new ApiError('INVALID_EVENTS', 'Invalid event batch.');
    return c.body(null, 204);
  });

  app.post('/api/repo/scan', async (c) => {
    const synthetic = deps.metrics.isSynthetic(c.req.raw.headers);
    const source = deps.metrics.sourceOf(c.req.raw.headers);
    const r = trusted(c) ? ({ ok: true } as const) : scans.take(who(c));
    if (!r.ok) {
      after(() => deps.metrics.emit('rate_limited', { scope: 'scan' }, { synthetic, source }));
      throw new ApiError(
        'TOO_MANY_SCANS',
        'Scan limit reached. Try again in a few minutes.',
        r.retryAfterSec,
      );
    }
    return scanRoute(c, { synthetic, source }, async (info) =>
      startScan(deps, await c.req.json().catch(() => ({})), info),
    );
  });

  app.get('/api/repo/scan/:id', async (c) => {
    const synthetic = deps.metrics.isSynthetic(c.req.raw.headers);
    const source = deps.metrics.sourceOf(c.req.raw.headers);
    return scanRoute(c, { synthetic, source }, (info) =>
      nextPage(deps, c.req.param('id'), c.req.query('cursor'), info),
    );
  });

  app.get('/api/repo/snapshot/:id', async (c) => {
    c.header('X-Robots-Tag', 'noindex, nofollow');
    return c.json(await getSnapshot(deps, c.req.param('id')));
  });

  async function scanRoute(
    c: Context,
    meta: { synthetic: boolean; source?: 'scan' },
    run: (info: ScanInfo) => Promise<unknown>,
  ) {
    const t0 = performance.now();
    const info: ScanInfo = { cost: 0, remaining: null, page: 0, cacheHit: false };
    try {
      const result = await run(info);
      const response = c.json(result);
      after(() => {
        if (info.scan)
          deps.metrics.emit(
            'repo_scan_success',
            scanSuccessProps(info.scan, info, Math.round(performance.now() - t0)),
            meta,
          );
      });
      return response;
    } catch (e) {
      after(() =>
        deps.metrics.emit(
          'repo_scan_error',
          { code: e instanceof ApiError ? e.code : 'UPSTREAM_ERROR' },
          meta,
        ),
      );
      throw e;
    }
  }

  // Static README badge (same bytes for everyone; only an aggregate impression event is recorded).
  app.get('/badge.svg', (c) => {
    after(() => deps.metrics.emit('badge_view', {}));
    return c.body(renderBadge(), 200, {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    });
  });

  app.get('/api/public-stats', async (c) => {
    c.header('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
    return c.json(await getPublicStats(deps));
  });

  app.get('/api/report/:id', async (c) => c.json(await loadReport(deps, c.req.param('id'))));

  // Admin/internal surfaces are invisible: anything not explicitly authorized is a plain 404.
  app.get('/auth/login', (c) => auth.login(c));
  app.get('/auth/callback', (c) => auth.callback(c));
  app.post('/auth/logout', (c) => {
    const s = auth.session(c);
    if (!s || c.req.header('x-csrf') !== s.csrf) return c.notFound();
    return auth.logout(c);
  });
  app.route('/api/admin', createAdminRoutes(deps, auth));

  app.post('/internal/rollup', async (c) => {
    const token = c.req.header('authorization')?.replace(/^Bearer /i, '') ?? '';
    if (!token || !(await oidc(token))) return c.notFound();
    const day = new Date(deps.now() - 86_400_000).toISOString().slice(0, 10);
    const today = new Date(deps.now()).toISOString().slice(0, 10);
    await runRollup(deps, day);
    await runRollup(deps, today);
    return c.json({ ok: true, days: [day, today] });
  });
  app.post('/internal/public-stats', async (c) => {
    const token = c.req.header('authorization')?.replace(/^Bearer /i, '') ?? '';
    if (!token || !(await oidc(token))) return c.notFound();
    return c.json(await refreshPublicStats(deps));
  });
  app.all('/internal/*', (c) => c.notFound());

  // Admin SPA: only served to authenticated admins; everyone else gets 404.
  const serveAdmin = async (c: Context) => {
    if (!(await auth.admin(c)) || !existsSync(adminDir)) return c.notFound();
    const rel = c.req.path.replace(/^\/admin\/?/, '');
    const file =
      rel && !rel.includes('..') && existsSync(`${adminDir}/${rel}`)
        ? `${adminDir}/${rel}`
        : `${adminDir}/index.html`;
    const { readFile } = await import('node:fs/promises');
    const ext = file.split('.').pop() ?? '';
    const types: Record<string, string> = {
      html: 'text/html; charset=utf-8',
      js: 'text/javascript',
      css: 'text/css',
      woff2: 'font/woff2',
      svg: 'image/svg+xml',
      json: 'application/json',
    };
    c.header('Cache-Control', 'no-store');
    return c.body(await readFile(file), 200, {
      'Content-Type': types[ext] ?? 'application/octet-stream',
    });
  };
  app.get('/admin', serveAdmin);
  app.get('/admin/*', serveAdmin);
  app.all('/admin', (c) => c.notFound());
  app.all('/admin/*', (c) => c.notFound());

  app.all('/api/*', (c) =>
    c.json({ error: { code: 'NOT_FOUND', message: 'Unknown API route' } }, 404),
  );

  if (existsSync(WEB_DIR)) {
    app.use('/*', serveStatic({ root: `./${WEB_DIR}` }));
    app.get('*', serveStatic({ path: `./${WEB_DIR}/index.html` }));
  }

  return app;
}
