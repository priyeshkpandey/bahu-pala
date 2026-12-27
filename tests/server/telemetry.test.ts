import { describe, expect, it, vi } from 'vitest';
import type { Publisher } from '../../src/server/metrics/buffer.ts';
import { EventBuffer } from '../../src/server/metrics/buffer.ts';
import type { EventRow } from '../../src/server/metrics/schema.ts';
import type { EventSink } from '../../src/server/metrics/sink.ts';
import { MemorySink } from '../../src/server/metrics/sink-memory.ts';
import { fakeNet, makeDeps, post, serveFixture } from './fakes.ts';

const ev = (
  name: string,
  props: object = {},
  id = `01HZZZZZZZ${Math.random().toString(36).slice(2, 10)}`,
) => ({ id, ts_client: Date.parse('2026-11-30T12:00:00Z'), name, seq: 1, props });
const batch = (events: unknown[], ctx: object = {}) => ({
  v: 1,
  ctx: {
    visitor_id: 'visitor_abcdef12',
    session_id: 'session_abcdef12',
    path: '/',
    tz: 'Asia/Kolkata',
    locale: 'en-IN',
    viewport: '1200x800',
    app_version: 'test',
    gpc: false,
    exp_stats: 'on',
    ...ctx,
  },
  events,
});
const sendEv = (
  app: { request: (u: string, i: RequestInit) => Response | Promise<Response> },
  body: unknown,
  headers: Record<string, string> = {},
) =>
  app.request('/api/ev', {
    method: 'POST',
    headers: {
      'x-forwarded-for': '9.9.9.9',
      'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17) Safari/604',
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const tick = () => new Promise((r) => setImmediate(r));

function setup(custom?: EventSink) {
  const net = fakeNet();
  const sink = new MemorySink();
  const d = makeDeps(net, undefined, custom ?? sink);
  return { net, sink, ...d };
}

describe('POST /api/ev', () => {
  it('returns 204 and writes enriched rows (UA bucketed, props as JSON string)', async () => {
    const { app, sink } = setup();
    const res = await sendEv(app, batch([ev('page_view', { view: 'home' }), ev('copy_markdown')]));
    expect(res.status).toBe(204);
    expect(sink.rows.events).toHaveLength(2);
    const row = sink.rows.events[0] as EventRow;
    expect(row).toMatchObject({
      name: 'page_view',
      device_class: 'mobile',
      os: 'ios',
      browser: 'safari',
      visitor_id: 'visitor_abcdef12',
      synthetic: false,
      exp_stats: 'on',
    });
    expect(JSON.parse(row.props as string)).toEqual({ view: 'home' });
    expect(JSON.stringify(sink.rows.events)).not.toContain('Mozilla'); // raw UA never stored
    expect(JSON.stringify(sink.rows.events)).not.toContain('9.9.9.9'); // no IP
  });

  it('drops unknown events, server-only events (no spoofing) and invalid props; strips unknown prop keys', async () => {
    const { app, sink } = setup();
    const res = await sendEv(
      app,
      batch([
        ev('totally_unknown'),
        ev('analyze_success', { score: 1 }),
        ev('api_analyze'),
        ev('finding_expand', { check: 1 }),
        ev('tab_switch', { tab: 'Overview', evil: 'x' }),
      ]),
    );
    expect(res.status).toBe(204);
    expect(sink.rows.events.map((r) => r.name)).toEqual(['tab_switch']);
    expect(JSON.parse(sink.rows.events[0]?.props as string)).toEqual({ tab: 'Overview' });
  });

  it('rejects malformed or oversized payloads with 400, never 5xx, and writes nothing', async () => {
    const { app, sink } = setup();
    expect((await sendEv(app, 'not json')).status).toBe(400);
    expect((await sendEv(app, { v: 2, events: [] })).status).toBe(400);
    expect(
      (await sendEv(app, batch(Array.from({ length: 51 }, () => ev('page_view', { view: 'x' })))))
        .status,
    ).toBe(400);
    expect((await sendEv(app, 'x'.repeat(40_000))).status).toBe(400);
    expect(sink.rows.events).toHaveLength(0);
  });

  it('honors GPC by accepting only the essential event set', async () => {
    const { app, sink } = setup();
    await sendEv(
      app,
      batch(
        [ev('page_view', { view: 'home' }), ev('scroll_depth', { pct: 50 }), ev('copy_markdown')],
        { gpc: true },
      ),
    );
    expect(sink.rows.events.map((r) => r.name)).toEqual(['page_view']);
  });

  it('marks smoke-test traffic synthetic', async () => {
    const { app, sink } = setup();
    await sendEv(app, batch([ev('page_view', { view: 'home' })]), { 'x-smoke-secret': 'smoke' });
    await sendEv(app, batch([ev('page_view', { view: 'home' })]), { 'x-smoke-secret': 'wrong' });
    expect(sink.rows.events.map((r) => r.synthetic)).toEqual([true, false]);
  });

  it('caps events per visitor per hour', async () => {
    const { app, sink } = setup();
    for (let i = 0; i < 7; i++)
      await sendEv(app, batch(Array.from({ length: 50 }, () => ev('page_view', { view: 'x' }))), {
        'x-forwarded-for': `1.1.${i}.1`,
      });
    expect(sink.rows.events.length).toBe(300);
  });

  it('kill-switch flag stops collection (cached flags refresh in the background)', async () => {
    const { app, sink, store, clock } = setup();
    await store.setFlag('METRICS_ENABLED', false);
    clock.t += 61_000;
    await sendEv(app, batch([ev('page_view', { view: 'a' })])); // triggers background refresh
    await tick();
    sink.rows.events.length = 0;
    const res = await sendEv(app, batch([ev('page_view', { view: 'b' })]));
    expect(res.status).toBe(204);
    expect(sink.rows.events).toHaveLength(0);
  });

  it('never fails the request when the sink throws', async () => {
    const { app } = setup({
      write: () => {
        throw new Error('sink down');
      },
    });
    expect((await sendEv(app, batch([ev('page_view', { view: 'a' })]))).status).toBe(204);
  });
});

describe('server-side events', () => {
  it('emits api_analyze + analyze_success after the response, without diff content or IPs', async () => {
    const { app, net, sink } = setup();
    serveFixture(net, 'honojs', 'hono', 5680, 'pull-5680');
    const res = await post(app, 'https://github.com/honojs/hono/pull/5680');
    expect(res.status).toBe(200);
    await tick();
    const names = sink.rows.events.map((r) => r.name);
    expect(names).toEqual(['api_analyze', 'analyze_success']);
    const api = JSON.parse(sink.rows.events[0]?.props as string);
    expect(api).toMatchObject({ cache_hit: false, files: 5, partial: false });
    expect(api.total_ms).toBeGreaterThanOrEqual(0);
    expect(Object.keys(api)).toEqual(
      expect.arrayContaining([
        'github_pull_ms',
        'github_files_ms',
        'registry_ms',
        'scan_ms',
        'persist_ms',
      ]),
    );
    const ok = JSON.parse(sink.rows.events[1]?.props as string);
    expect(ok).toMatchObject({
      ai_signal: true,
      band: 'Low',
      counts_toward_stats: true,
      language: 'typescript',
    });
    const dump = JSON.stringify(sink.rows.events);
    expect(dump).not.toContain('@@ '); // no patch text
    expect(dump).not.toContain('1.1.1.1');
  });

  it('emits analyze_error and rate_limited events', async () => {
    const { app, sink } = setup();
    await post(app, 'https://github.com/a/b/issues/1');
    for (let i = 0; i < 30; i++) await post(app, 'bad');
    await tick();
    const names = sink.rows.events.map((r) => r.name);
    expect(names).toContain('analyze_error');
    expect(names).toContain('rate_limited');
    const err = sink.rows.events.find((r) => r.name === 'analyze_error');
    expect(JSON.parse(err?.props as string)).toMatchObject({
      error_code: 'NOT_A_PR',
      http_status: 400,
    });
  });
});

describe('EventBuffer', () => {
  const rows = (n: number): EventRow[] =>
    Array.from({ length: n }, (_, i) => ({ id: String(i), ts: 't', name: 'x' }));

  it('push never blocks on a slow publisher and batches deliveries', async () => {
    const sent: number[] = [];
    const slow: Publisher = {
      publish: (r) =>
        new Promise((res) =>
          setTimeout(() => {
            sent.push(r.length);
            res();
          }, 20),
        ),
    };
    const b = new EventBuffer(slow, { flushAt: 100 });
    const t0 = performance.now();
    b.push(rows(250));
    expect(performance.now() - t0).toBeLessThan(25); // generous: CI shares CPU; the point is "not 20 ms x batches"
    await b.flush();
    expect(sent.reduce((a, c) => a + c, 0)).toBe(250);
    expect(Math.max(...sent)).toBeLessThanOrEqual(100);
  });

  it('retries with backoff, then drops and counts', async () => {
    const publish = vi.fn().mockRejectedValue(new Error('down'));
    const b = new EventBuffer({ publish }, { retries: 2, baseDelayMs: 1 });
    b.push(rows(3));
    await b.flush();
    expect(publish).toHaveBeenCalledTimes(3);
    expect(b.dropped).toBe(3);
  });

  it('recovers when the publisher comes back during retries', async () => {
    const publish = vi.fn().mockRejectedValueOnce(new Error('blip')).mockResolvedValue(undefined);
    const b = new EventBuffer({ publish }, { baseDelayMs: 1 });
    b.push(rows(2));
    await b.flush();
    expect(b.dropped).toBe(0);
    expect(b.published).toBe(2);
  });

  it('drops oldest beyond the cap and shutdown flushes', async () => {
    const got: string[] = [];
    const b = new EventBuffer(
      {
        publish: async (r) => {
          got.push(...r.map((x) => x.id));
        },
      },
      { maxRows: 5, flushAt: 1000 },
    );
    b.push(rows(8));
    expect(b.dropped).toBe(3);
    await b.shutdown(1000);
    expect(got).toEqual(['3', '4', '5', '6', '7']);
  });
});

describe('traffic source tagging (daily scan)', () => {
  it('stamps _src=scan on client rows when x-traffic-source: scan is sent, not otherwise', async () => {
    const { app, sink } = setup();
    await sendEv(app, batch([ev('page_view', { view: 'home' })]), { 'x-traffic-source': 'scan' });
    await sendEv(app, batch([ev('page_view', { view: 'home' })]));
    const [scan, organic] = sink.rows.events as EventRow[];
    expect(JSON.parse(scan?.props ?? '{}')._src).toBe('scan');
    expect(JSON.parse(organic?.props ?? '{}')._src).toBeUndefined();
    expect(scan?.synthetic).toBe(false);
  });

  it('accepts cta_click and outbound_click and rejects extra junk shapes', async () => {
    const { app, sink } = setup();
    await sendEv(
      app,
      batch([
        ev('cta_click', { id: 'install-action', view: 'home' }),
        ev('outbound_click', { host: 'github.com', view: 'r' }),
        ev('cta_click', { nope: 1 }),
      ]),
    );
    expect(sink.rows.events).toHaveLength(2);
  });
});
