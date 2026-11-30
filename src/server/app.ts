import { existsSync } from 'node:fs';
import { getConnInfo } from '@hono/node-server/conninfo';
import { serveStatic } from '@hono/node-server/serve-static';
import type { Context } from 'hono';
import { Hono } from 'hono';
import { env } from './config.ts';
import type { Deps } from './deps.ts';
import { ApiError } from './errors.ts';
import { ipHash, TokenBucketLimiter } from './ratelimit.ts';
import { analyzeUrl, loadReport } from './routes/analyze.ts';

const WEB_DIR = 'dist/web';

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
  const who = (c: Context) => ipHash(clientIp(c), deps.now(), env.ipHashPepper);

  // Security headers skeleton; full CSP is finalized in Phase 7.
  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    c.header('X-Frame-Options', 'DENY');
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

  app.get('/healthz', (c) => c.json({ ok: true }));

  app.post('/api/analyze', async (c) => {
    const r = analyses.take(who(c));
    if (!r.ok)
      throw new ApiError(
        'RATE_LIMITED',
        'Analysis limit reached. Try again in a few minutes.',
        r.retryAfterSec,
      );
    const body: unknown = await c.req.json().catch(() => ({}));
    return c.json(await analyzeUrl(deps, body));
  });

  app.get('/api/report/:id', async (c) => c.json(await loadReport(deps, c.req.param('id'))));

  app.all('/api/*', (c) =>
    c.json({ error: { code: 'NOT_FOUND', message: 'Unknown API route' } }, 404),
  );

  if (existsSync(WEB_DIR)) {
    app.use('/*', serveStatic({ root: `./${WEB_DIR}` }));
    app.get('*', serveStatic({ path: `./${WEB_DIR}/index.html` }));
  }

  return app;
}
