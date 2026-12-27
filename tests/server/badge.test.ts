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
