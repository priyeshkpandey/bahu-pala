import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app.ts';
import { createDeps } from '../../src/server/deps.ts';

describe('app', () => {
  const app = createApp(createDeps());

  it('serves /healthz', async () => {
    const res = await app.request('/healthz');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('returns a JSON error contract for unknown API routes', async () => {
    const res = await app.request('/api/nope');
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe('NOT_FOUND');
  });
});

describe('hardening', () => {
  const app = createApp(createDeps());

  it('sets CSP, HSTS and friends on every response', async () => {
    const res = await app.request('/healthz');
    expect(res.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(res.headers.get('strict-transport-security')).toContain('max-age=');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
  });

  it.each(['/admin', '/admin/x', '/internal/rollup', '/api/admin/overview'])(
    'returns plain 404 for %s',
    async (path) => {
      const res = await app.request(path, {
        method: path.startsWith('/internal') ? 'POST' : 'GET',
      });
      expect(res.status).toBe(404);
    },
  );
});
