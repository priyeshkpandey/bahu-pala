import { existsSync } from 'node:fs';
import { getConnInfo } from '@hono/node-server/conninfo';
import { serveStatic } from '@hono/node-server/serve-static';
import type { Context } from 'hono';
import { Hono } from 'hono';
import { env } from './config.ts';
import type { Deps } from './deps.ts';
import { ApiError } from './errors.ts';
import { analyzeSuccessProps, Collector } from './metrics/collector.ts';
import { ipHash, TokenBucketLimiter } from './ratelimit.ts';
import { analyzeUrl, loadReport } from './routes/analyze.ts';
import type { ScanInfo } from './routes/repo.ts';
import { getSnapshot, nextPage, scanSuccessProps, startScan } from './routes/repo.ts';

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

/** Runs after the current handler returns; failures are swallowed. */
function after(fn: () => void): void {
  setImmediate(() => {
    try {
      fn();
    } catch {
      // metrics must never throw
    }
  });
}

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

export function createApp(deps: Deps): Hono {
  const app = new Hono();
  const general = new TokenBucketLimiter(120, 60_000, deps.now);
  const analyses = new TokenBucketLimiter(30, 600_000, deps.now);
  const scans = new TokenBucketLimiter(6, 600_000, deps.now);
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

  app.use('/api/*', async (c, next) => {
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
    const r = analyses.take(who(c));
    if (!r.ok) {
      after(() => deps.metrics.emit('rate_limited', { scope: 'analyze' }, { synthetic }));
      throw new ApiError(
        'RATE_LIMITED',
        'Analysis limit reached. Try again in a few minutes.',
        r.retryAfterSec,
      );
    }
    const col = new Collector();
    try {
      const body: unknown = await c.req.json().catch(() => ({}));
      const result = await analyzeUrl(deps, body, col);
      const response = c.json(result);
      // Metrics are emitted after the response is built (never on the user's critical path).
      after(() => {
        const m = deps.metrics;
        m.emit(
          'api_analyze',
          {
            ...col.stages,
            total_ms: col.totalMs(),
            cache_hit: result.cached,
            stale: result.stale ?? false,
            github_rate_remaining: deps.state.githubRemaining ?? null,
            files: result.report.stats.files,
            partial: result.report.partial,
            checks_fired: result.report.checksFired,
          },
          { report_id: result.id, synthetic },
        );
        m.emit('analyze_success', analyzeSuccessProps(result.report, result.cached), {
          report_id: result.id,
          synthetic,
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
          { synthetic },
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
    });
    if (status === 400) throw new ApiError('INVALID_EVENTS', 'Invalid event batch.');
    return c.body(null, 204);
  });

  app.post('/api/repo/scan', async (c) => {
    const synthetic = deps.metrics.isSynthetic(c.req.raw.headers);
    const r = scans.take(who(c));
    if (!r.ok) {
      after(() => deps.metrics.emit('rate_limited', { scope: 'scan' }, { synthetic }));
      throw new ApiError(
        'TOO_MANY_SCANS',
        'Scan limit reached. Try again in a few minutes.',
        r.retryAfterSec,
      );
    }
    return scanRoute(c, synthetic, async (info) =>
      startScan(deps, await c.req.json().catch(() => ({})), info),
    );
  });

  app.get('/api/repo/scan/:id', async (c) => {
    const synthetic = deps.metrics.isSynthetic(c.req.raw.headers);
    return scanRoute(c, synthetic, (info) =>
      nextPage(deps, c.req.param('id'), c.req.query('cursor'), info),
    );
  });

  app.get('/api/repo/snapshot/:id', async (c) => {
    c.header('X-Robots-Tag', 'noindex, nofollow');
    return c.json(await getSnapshot(deps, c.req.param('id')));
  });

  async function scanRoute(
    c: Context,
    synthetic: boolean,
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
            { synthetic },
          );
      });
      return response;
    } catch (e) {
      after(() =>
        deps.metrics.emit(
          'repo_scan_error',
          { code: e instanceof ApiError ? e.code : 'UPSTREAM_ERROR' },
          { synthetic },
        ),
      );
      throw e;
    }
  }

  app.get('/api/report/:id', async (c) => c.json(await loadReport(deps, c.req.param('id'))));

  // Admin/internal surfaces are invisible until built (Phase 5), and to non-admins afterwards: plain 404.
  app.all('/admin', (c) => c.notFound());
  app.all('/admin/*', (c) => c.notFound());
  app.all('/internal/*', (c) => c.notFound());
  app.all('/api/admin/*', (c) => c.notFound());

  app.all('/api/*', (c) =>
    c.json({ error: { code: 'NOT_FOUND', message: 'Unknown API route' } }, 404),
  );

  if (existsSync(WEB_DIR)) {
    app.use('/*', serveStatic({ root: `./${WEB_DIR}` }));
    app.get('*', serveStatic({ path: `./${WEB_DIR}/index.html` }));
  }

  return app;
}
