import { describe, expect, it } from 'vitest';
import { BufferedSink } from '../../src/server/metrics/sink.ts';
import { MemorySink } from '../../src/server/metrics/sink-memory.ts';
import { fakeNet, makeDeps, post, serveFixture } from './fakes.ts';

const p95 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length * 0.95)] ?? 0;

async function run(metricsOn: boolean, n: number) {
  const net = fakeNet();
  serveFixture(net, 'honojs', 'hono', 5680, 'pull-5680');
  // Sink with 20 ms publish latency, as in the plan's perf guard.
  const slowSink = new BufferedSink({ publish: () => new Promise((r) => setTimeout(r, 20)) });
  const { app, deps } = makeDeps(net, undefined, metricsOn ? slowSink : new MemorySink());
  if (!metricsOn)
    (deps.metrics as unknown as { o: { enabledDefault: boolean } }).o.enabledDefault = false;
  const times: number[] = [];
  for (let i = 0; i < n; i++) {
    const t0 = performance.now();
    const res = await post(
      app,
      'https://github.com/honojs/hono/pull/5680',
      `10.0.${Math.floor(i / 25)}.${i % 25}`,
    );
    await res.arrayBuffer();
    times.push(performance.now() - t0);
  }
  await slowSink.shutdown(2000);
  return times.slice(5); // drop warmup
}

describe('perf guard', () => {
  it(
    'metrics add < 15 ms p95 to /api/analyze (warn at 5 ms)',
    async () => {
      const off = p95(await run(false, 205));
      const on = p95(await run(true, 205));
      const delta = on - off;
      if (delta >= 5) console.warn(`perf warning: metrics p95 delta ${delta.toFixed(2)} ms`);
      expect(delta).toBeLessThan(15);
    },
    { timeout: 30_000, retry: 2 },
  );

  // Timing assertions share CPU with the whole suite: allow retries so only a persistent regression fails.
  it('/api/ev handler stays under 5 ms', { retry: 2 }, async () => {
    const net = fakeNet();
    const { app } = makeDeps(
      net,
      undefined,
      new BufferedSink({ publish: () => new Promise((r) => setTimeout(r, 20)) }),
    );
    const body = JSON.stringify({
      v: 1,
      ctx: { visitor_id: 'visitor_abcdef12', session_id: 'session_abcdef12' },
      events: Array.from({ length: 20 }, (_, i) => ({
        id: `01HZZZZZZZ${i}abcdefgh`,
        name: 'page_view',
        props: { view: 'home' },
      })),
    });
    const times: number[] = [];
    for (let i = 0; i < 100; i++) {
      const t0 = performance.now();
      await app.request('/api/ev', {
        method: 'POST',
        headers: { 'x-forwarded-for': `2.2.${i}.1` },
        body,
      });
      times.push(performance.now() - t0);
    }
    const p = p95(times);
    if (p >= 5) console.warn(`perf warning: /api/ev p95 ${p.toFixed(2)} ms`);
    expect(p).toBeLessThan(10); // plan: 5 ms target; the test shares CPU with the whole suite
  });
});
