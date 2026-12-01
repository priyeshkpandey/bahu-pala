import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app.ts';
import { createDeps } from '../../src/server/deps.ts';

describe('app', () => {
  const app = createApp(createDeps());

  it('serves /health', async () => {
    const res = await app.request('/health');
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
    const res = await app.request('/health');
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

const CONFIG = '../../src/server/config.ts';

describe('fail-closed configuration and body limits', () => {
  it('refuses to boot in production without real secrets', async () => {
    const { vi } = await import('vitest');
    vi.resetModules();
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('STORAGE', 'gcp');
    vi.stubEnv('SESSION_SECRET', '');
    vi.stubEnv('IP_HASH_PEPPER', 'x'.repeat(32));
    await expect(import(/* @vite-ignore */ `${CONFIG}?prod1`)).rejects.toThrow(/SESSION_SECRET/);
    vi.stubEnv('SESSION_SECRET', 'y'.repeat(32));
    await expect(import(/* @vite-ignore */ `${CONFIG}?prod2`)).resolves.toBeDefined();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('rejects oversized API bodies with 413 before parsing', async () => {
    const app = createApp(createDeps());
    const res = await app.request('/api/analyze', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'x'.repeat(100_000) }),
    });
    expect(res.status).toBe(413);
  });
});

describe('secret handling', () => {
  it('trims trailing newlines from secrets (Secret Manager values often carry one)', async () => {
    const { vi } = await import('vitest');
    vi.resetModules();
    vi.stubEnv('SMOKE_SECRET', 'abc123\n');
    vi.stubEnv('GITHUB_TOKEN', 'tok\n');
    const { env } = await import(/* @vite-ignore */ `${CONFIG}?trim`);
    expect(env.smokeSecret).toBe('abc123');
    expect(env.githubToken).toBe('tok');
    vi.unstubAllEnvs();
    vi.resetModules();
  });
});
