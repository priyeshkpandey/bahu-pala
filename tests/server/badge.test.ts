import { describe, expect, it } from 'vitest';
import type { EventRow } from '../../src/server/metrics/schema.ts';
import { MemorySink } from '../../src/server/metrics/sink-memory.ts';
import { fakeNet, makeDeps } from './fakes.ts';

const tick = () => new Promise((r) => setImmediate(r));

describe('GET /badge.svg', () => {
  it('serves a static, cacheable SVG with no identifying content and records one aggregate event', async () => {
    const sink = new MemorySink();
    const { app } = makeDeps(fakeNet(), undefined, sink);
    const res = await app.request('/badge.svg?repo=secret/repo', {
      headers: { referer: 'https://github.com/secret/repo' },
    });
    const body = await res.text();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('image/svg+xml');
    expect(res.headers.get('cache-control')).toContain('max-age=3600');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(body).toContain('<svg');
    expect(body).toContain('PR Risk Gate');
    expect(body).not.toContain('secret');
    const again = await (await app.request('/badge.svg')).text();
    expect(again).toBe(body); // identical for every request
    await tick();
    const rows = (sink.rows.events as EventRow[]).filter((r) => r.name === 'badge_view');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.props).toBe('{}'); // no referer, repo or IP in the event
    expect(rows[0]?.visitor_id ?? null).toBeNull();
  });
});

describe('custom-domain redirect', () => {
  it('301s browsers on *.run.app to the canonical host but not API, health or badge', async () => {
    const { env } = await import('../../src/server/config.ts');
    const prev = env.publicUrl;
    env.publicUrl = 'https://example-canonical.test';
    try {
      const { app } = makeDeps(fakeNet());
      const old = 'https://svc-123.a.run.app';
      const r = await app.request(`${old}/privacy?x=1`);
      expect(r.status).toBe(301);
      expect(r.headers.get('location')).toBe('https://example-canonical.test/privacy?x=1');
      for (const path of ['/health', '/badge.svg', '/api/public-stats'])
        expect((await app.request(`${old}${path}`)).status, path).not.toBe(301);
      expect((await app.request(`${old}/api/ev`, { method: 'POST', body: '{}' })).status).not.toBe(
        301,
      );
      expect((await app.request('https://example-canonical.test/privacy')).status).not.toBe(301);
    } finally {
      env.publicUrl = prev;
    }
  });
});
