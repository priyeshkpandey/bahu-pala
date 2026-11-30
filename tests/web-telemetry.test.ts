import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BatchSchema, CLIENT_EVENTS } from '../src/server/metrics/events.ts';

// Minimal browser globals so the real client module runs in Node.
function stubBrowser(over: { dnt?: string } = {}) {
  const store = new Map<string, string>();
  const mk = () => ({
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  });
  vi.stubGlobal('localStorage', mk());
  vi.stubGlobal('sessionStorage', mk());
  vi.stubGlobal('location', {
    pathname: '/r/abc12345',
    search: '?utm_source=hn&x=1',
    hostname: 'app.test',
  });
  vi.stubGlobal('document', {
    referrer: 'https://news.ycombinator.com/item?id=1',
    visibilityState: 'visible',
    addEventListener: () => {},
  });
  vi.stubGlobal('navigator', {
    language: 'en-IN',
    doNotTrack: over.dnt ?? '0',
    sendBeacon: undefined,
  });
  vi.stubGlobal('window', { requestIdleCallback: undefined });
  vi.stubGlobal('innerWidth', 1200);
  vi.stubGlobal('innerHeight', 800);
  const sent: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_u: string, init: { body: string }) => {
      sent.push(JSON.parse(init.body));
      return new Response(null, { status: 204 });
    }),
  );
  return sent;
}

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
});

describe('client telemetry', () => {
  it('track() is synchronous, queues without network, and flushes batches that satisfy the server schema', async () => {
    const sent = stubBrowser();
    const { track, flush, startWorkflow } = await import('../src/web/telemetry/track.ts');
    startWorkflow();
    const t0 = performance.now();
    for (let i = 0; i < 10; i++) track('tab_switch', { tab: 'Overview' });
    track('feedback_useful', { report_id: 'abc12345', vote: 'up', tags: ['confusing'] });
    expect(performance.now() - t0).toBeLessThan(20);
    expect(sent).toHaveLength(0); // nothing sent inside handlers
    flush(false);
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toHaveLength(1);
    const parsed = BatchSchema.parse(sent[0]); // wire contract matches the server allowlist
    expect(parsed.events[0]?.name).toBe('session_start');
    expect(parsed.events.every((e) => e.name in CLIENT_EVENTS)).toBe(true);
    expect(parsed.events.at(-1)?.report_id).toBe('abc12345');
    expect(parsed.events.find((e) => e.name === 'tab_switch')?.workflow_id).toBeTruthy();
    expect(parsed.ctx).toMatchObject({
      utm: 'utm_source=hn',
      referrer_host: 'news.ycombinator.com',
      locale: 'en-IN',
      gpc: false,
    });
    const seqs = parsed.events.map((e) => e.seq ?? -1);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  });

  it('uses a fresh in-memory visitor id under DNT/GPC (nothing persisted)', async () => {
    stubBrowser({ dnt: '1' });
    const { visitorId, gpc } = await import('../src/web/telemetry/session.ts');
    expect(gpc).toBe(true);
    expect(visitorId()).toBeTruthy();
    expect(localStorage.getItem('bp_vid')).toBeNull();
  });

  it('persists the visitor id otherwise and assigns a stable 90/10 holdout', async () => {
    stubBrowser();
    const { visitorId, expStats } = await import('../src/web/telemetry/session.ts');
    const id = visitorId();
    expect(localStorage.getItem('bp_vid')).toBe(id);
    expect(['on', 'off']).toContain(expStats());
    const { fnv } = await import('../src/web/telemetry/ids.ts');
    const off = Array.from({ length: 2000 }, (_, i) => fnv(`visitor-${i}`) % 10 === 0).filter(
      Boolean,
    ).length;
    expect(off).toBeGreaterThan(120);
    expect(off).toBeLessThan(280);
  });

  it('requeues on failure, caps attempts, and caps the queue at 500 (reporting metrics_dropped)', async () => {
    const sent = stubBrowser();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline');
      }),
    );
    const { track, flush } = await import('../src/web/telemetry/track.ts');
    for (let i = 0; i < 520; i++) track('tab_switch', { tab: 'x' });
    for (let i = 0; i < 4; i++) {
      flush(false);
      await new Promise((r) => setTimeout(r, 0));
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_u: string, init: { body: string }) => {
        sent.push(JSON.parse(init.body));
        return new Response(null, { status: 204 });
      }),
    );
    flush(false);
    await new Promise((r) => setTimeout(r, 0));
    const names = (sent as Array<{ events: Array<{ name: string }> }>).flatMap((b) =>
      b.events.map((e) => e.name),
    );
    expect(names).toContain('metrics_dropped'); // overflow + exhausted retries are counted, not silent
  });
});
