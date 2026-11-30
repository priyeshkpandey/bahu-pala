import { existsSync } from 'node:fs';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import type { Deps } from './deps.ts';

const WEB_DIR = 'dist/web';

export function createApp(_deps: Deps): Hono {
  const app = new Hono();

  // Security headers skeleton; full CSP is finalized in Phase 7.
  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    c.header('X-Frame-Options', 'DENY');
  });

  app.get('/healthz', (c) => c.json({ ok: true }));

  app.all('/api/*', (c) =>
    c.json({ error: { code: 'NOT_FOUND', message: 'Unknown API route' } }, 404),
  );

  if (existsSync(WEB_DIR)) {
    app.use('/*', serveStatic({ root: `./${WEB_DIR}` }));
    app.get('*', serveStatic({ path: `./${WEB_DIR}/index.html` }));
  }

  return app;
}
