import { describe, expect, it } from 'vitest';
import { analyzePr } from '../../src/core/analyze.ts';
import type { Row } from '../../src/server/analytics/analytics.ts';
import { MemoryAnalytics } from '../../src/server/analytics/memory.ts';
import { createApp } from '../../src/server/app.ts';
import { analyzeSuccessProps } from '../../src/server/metrics/collector.ts';
import { resetStatsCache } from '../../src/server/routes/stats.ts';
import type { BaselineDoc, PublicStatsDoc } from '../../src/server/stats/compute.ts';
import { computePublicStats } from '../../src/server/stats/compute.ts';
import { HYSTERESIS, MIN_SAMPLE, tileState } from '../../src/server/stats/gates.ts';
import { ctx as coreCtx, file, pr } from '../core/helpers.ts';
import { fakeNet, makeDeps, post, serveFixture } from './fakes.ts';

const NOW = Date.parse('2026-12-01T12:00:00Z');

class Canned extends MemoryAnalytics {
  constructor(private canned: Record<string, Row[]>) {
    super();
  }
  override async query(name: string): Promise<Row[]> {
    const r = this.canned[name];
    if (!r) throw new Error(`no canned rows for ${name}`);
    return r;
  }
}

const rich = (over: Record<string, Row[]> = {}): Record<string, Row[]> => ({
  'public.core': [
    {
      n: 412,
      n_ai: 120,
      n_other: 292,
      gap_ai: 41,
      gap_other: 60,
      n_top3: 300,
      top3_median: 0.62,
      score_median: 31,
      score_median_ai: 44,
      score_median_other: 27,
      phantom_deps: 37,
      phantom_reports: 20,
      secrets: 6,
      secret_reports: 5,
      since: '2026-11-15',
    },
  ],
  'public.hist': [
    { bucket: 0, n: 100 },
    { bucket: 3, n: 50 },
    { bucket: 9, n: 2 },
  ],
  'public.pulse': Array.from({ length: 7 }, (_, i) => ({
    day: `2026-11-${24 + i}`,
    n: 10 + i,
    last_ts: '2026-12-01T11:56:00Z',
    last24h: i === 6 ? 40 : 0,
  })),
  'public.top_check': [{ check_id: 'C2', fired: 60, total: 200 }],
  'public.totals': [{ reports: 1284, repos: 311, since: '2026-11-01' }],
  'public.ticker': [
    { language: 'python', loc: 1240, band: 'High' },
    { language: 'go', loc: 30, band: 'Low' },
  ],
  ...over,
});
const baseline = (tiles: BaselineDoc['tiles']): BaselineDoc => ({
  basis: 'benchmark of 312 public PRs (Nov 2026)',
  tiles,
});

describe('tile gates and hysteresis', () => {
  it.each([
    ['S1', 29, false, undefined, 'hidden'],
    ['S1', 30, false, undefined, 'live'],
    ['S1', 29, true, undefined, 'baseline'],
    ['S3', 4, false, undefined, 'hidden'],
    ['S3', 5, true, undefined, 'live'],
    ['S4', 3, false, undefined, 'live'],
    ['S5', 49, true, undefined, 'baseline'],
    ['S8', 99, false, undefined, 'hidden'],
    ['S8', 100, false, undefined, 'live'],
  ] as const)('%s with n=%i baseline=%s previous=%s -> %s', (id, n, hasBase, prev, expected) => {
    expect(tileState(id, n, hasBase, prev)).toBe(expected);
  });
  it('stays live while the sample is >= 70% of the minimum, then falls back', () => {
    const min = MIN_SAMPLE.S2;
    expect(tileState('S2', Math.ceil(min * HYSTERESIS), true, 'live')).toBe('live');
    expect(tileState('S2', Math.ceil(min * HYSTERESIS) - 1, true, 'live')).toBe('baseline');
    expect(tileState('S2', Math.ceil(min * HYSTERESIS), true, 'baseline')).toBe('baseline'); // no hysteresis for non-live
  });
});

describe('computePublicStats', () => {
  it('produces live tiles with values, sample sizes, windows and counts only', async () => {
    const doc = await computePublicStats(new Canned(rich()), undefined, undefined, NOW);
    expect(doc.tiles.S1).toMatchObject({
      state: 'live',
      n: 120,
      value: { ai_pct: 34.2, other_pct: 20.5, n_ai: 120, n_other: 292 },
      window: 'last 30 days',
    });
    expect(doc.tiles.S2?.value).toMatchObject({ median_pct: 62 });
    expect(doc.tiles.S3?.value).toEqual({ count: 37, reports: 20 });
    expect(doc.tiles.S5?.value).toMatchObject({
      median: 31,
      median_ai: 44,
      median_other: 27,
      hist: [100, 0, 0, 50, 0, 0, 0, 0, 0, 2],
    });
    expect(doc.tiles.S6).toMatchObject({
      state: 'live',
      window: 'last 7 days',
      value: { check: 'C2', pct: 30 },
    });
    expect(doc.tiles.S7?.value).toEqual({ today: 40, last_minutes_ago: 4 });
    expect(doc.tiles.S8?.value).toEqual({ reports: 1284, repos: 311 });
    expect(doc.ticker).toEqual([
      { language: 'python', size: 'very large', band: 'High' },
      { language: 'go', size: 'small', band: 'Low' },
    ]);
    expect(doc.spark).toHaveLength(7);
  });

  it('NEVER publishes repository, owner, author or package names', async () => {
    const dirty = rich({
      'public.ticker': [
        {
          language: 'python',
          loc: 10,
          band: 'Low',
          owner: 'secret-org',
          repo: 'secret-repo',
          pr_number: 7,
          name: 'evil-pkg',
        },
      ],
    });
    const body = JSON.stringify(
      await computePublicStats(new Canned(dirty), undefined, undefined, NOW),
    );
    for (const leaked of ['secret-org', 'secret-repo', 'evil-pkg', 'owner', 'author'])
      expect(body).not.toContain(leaked);
    expect(Object.keys(JSON.parse(body).ticker[0]).sort()).toEqual(['band', 'language', 'size']);
  });

  it('hides tiles below their gate when there is no baseline, and omits the ticker below 10 analyses/24h', async () => {
    const tiny = rich({
      'public.core': [
        {
          n: 8,
          n_ai: 2,
          n_other: 6,
          gap_ai: 1,
          gap_other: 1,
          n_top3: 3,
          top3_median: 0.5,
          score_median: 20,
          phantom_deps: 0,
          secrets: 0,
        },
      ],
      'public.pulse': [{ day: '2026-12-01', n: 3, last_ts: '2026-12-01T11:00:00Z', last24h: 3 }],
      'public.totals': [{ reports: 3, repos: 2 }],
      'public.top_check': [],
    });
    const doc = await computePublicStats(new Canned(tiny), undefined, undefined, NOW);
    for (const id of ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9'] as const)
      expect(doc.tiles[id]?.state).toBe('hidden');
    expect(doc.ticker).toEqual([]);
    expect(doc.spark).toEqual([]);
  });

  it('falls back to baseline per tile and never blends baseline with live numbers', async () => {
    const tiny = rich({
      'public.core': [
        {
          n: 40,
          n_ai: 10,
          n_other: 30,
          gap_ai: 5,
          gap_other: 6,
          n_top3: 40,
          top3_median: 0.7,
          score_median: 33,
          phantom_deps: 0,
          secrets: 0,
        },
      ],
    });
    const b = baseline({
      S1: { value: { ai_pct: 33, other_pct: 18, n_ai: 150, n_other: 150 }, n: 150 },
      S2: { value: { median_pct: 60 }, n: 280 },
    });
    const doc = await computePublicStats(new Canned(tiny), b, undefined, NOW);
    expect(doc.tiles.S1).toMatchObject({
      state: 'baseline',
      basis: b.basis,
      value: { ai_pct: 33, n_ai: 150 },
    }); // live n_ai=10 < 30
    expect(doc.tiles.S2).toMatchObject({ state: 'live', value: { median_pct: 70 } }); // live gate passed: live numbers only
    expect(doc.tiles.S3?.state).toBe('hidden'); // no baseline, below gate
    expect(JSON.stringify(doc.tiles.S1)).not.toContain('"ai_pct":50'); // live S1 value (5/10) never leaks into a baseline tile
  });

  it('keeps a live tile live under hysteresis using the previous value', async () => {
    const first = await computePublicStats(new Canned(rich()), undefined, undefined, NOW);
    const dip = rich({
      'public.core': [
        {
          n: 412,
          n_ai: 25,
          n_other: 292,
          gap_ai: 8,
          gap_other: 60,
          n_top3: 300,
          top3_median: 0.62,
          score_median: 31,
          phantom_deps: 37,
          secrets: 6,
        },
      ],
    });
    const next = await computePublicStats(new Canned(dip), undefined, first, NOW + 3600_000);
    expect(next.tiles.S1?.state).toBe('live'); // 25 >= 0.7 * 30 = 21
    const lower = rich({
      'public.core': [
        {
          n: 412,
          n_ai: 20,
          n_other: 292,
          gap_ai: 6,
          gap_other: 60,
          n_top3: 300,
          top3_median: 0.62,
          score_median: 31,
          phantom_deps: 37,
          secrets: 6,
        },
      ],
    });
    expect(
      (await computePublicStats(new Canned(lower), undefined, first, NOW)).tiles.S1?.state,
    ).toBe('hidden');
  });
});

describe('public stats endpoints and integrity', () => {
  function setup(
    canned: Record<string, Row[]> = rich(),
    oidc: (t: string) => Promise<boolean> = async (t) => t === 'good',
  ) {
    resetStatsCache();
    const net = fakeNet();
    const d = makeDeps(net);
    d.deps.analytics = new Canned(canned);
    const app = createApp(d.deps, { auth: { secret: 's', allowLogins: [] }, oidc });
    return { ...d, app };
  }

  it('serves an empty, cacheable document before any compute; the strip then has nothing to show', async () => {
    const { app } = setup();
    const res = await app.request('/api/public-stats');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('max-age=300');
    expect(await res.json()).toMatchObject({ tiles: {}, ticker: [], spark: [] });
  });

  it('/internal/public-stats needs a verified OIDC token, computes, stores and serves without admin health data', async () => {
    const { app, store } = setup();
    expect((await app.request('/internal/public-stats', { method: 'POST' })).status).toBe(404);
    const ok = await app.request('/internal/public-stats', {
      method: 'POST',
      headers: { authorization: 'Bearer good' },
    });
    expect(await ok.json()).toEqual({ ok: true });
    expect(await store.getStatsDoc('current')).toBeDefined();
    resetStatsCache();
    const pub = await (await app.request('/api/public-stats')).json();
    expect(pub.tiles.S8).toMatchObject({ state: 'live', value: { reports: 1284, repos: 311 } });
    expect(pub.health).toBeUndefined();
    expect(pub.server_time).toBeTruthy();
  });

  it('a failed recompute keeps the previous document and records public_stats_failed', async () => {
    const { app, store, deps } = setup();
    await app.request('/internal/public-stats', {
      method: 'POST',
      headers: { authorization: 'Bearer good' },
    });
    const before = JSON.stringify(await store.getStatsDoc('current'));
    deps.analytics = new Canned({}); // every query now throws
    const res = await app.request('/internal/public-stats', {
      method: 'POST',
      headers: { authorization: 'Bearer good' },
    });
    expect(await res.json()).toEqual({ ok: false });
    expect(JSON.stringify(await store.getStatsDoc('current'))).toBe(before);
    await new Promise((r) => setImmediate(r));
    expect(
      (deps.sink as unknown as { rows: { events: Array<{ name: string }> } }).rows.events.some(
        (e) => e.name === 'public_stats_failed',
      ),
    ).toBe(true);
  });

  it('counts_toward_stats: false for cached reports, dependency bots and clients over 5 reports/day', async () => {
    const report = analyzePr(pr([file('src/a.ts')]), coreCtx());
    expect(analyzeSuccessProps(report, false, true).counts_toward_stats).toBe(true);
    expect(analyzeSuccessProps(report, true, true).counts_toward_stats).toBe(false);
    expect(analyzeSuccessProps(report, false, false).counts_toward_stats).toBe(false);
    expect(analyzeSuccessProps({ ...report, depBot: true }, false, true).counts_toward_stats).toBe(
      false,
    );

    const net = fakeNet();
    for (let n = 1; n <= 7; n++) serveFixture(net, 'o', 'r', n, 'pull-5671', { sha: `sha${n}` });
    const d = makeDeps(net);
    const app = createApp(d.deps, { auth: { secret: 's', allowLogins: [] } });
    for (let n = 1; n <= 7; n++) await post(app, `https://github.com/o/r/pull/${n}`, '7.7.7.7');
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
    const flags = (
      d.deps.sink as unknown as { rows: { events: Array<{ name: string; props: string }> } }
    ).rows.events
      .filter((e) => e.name === 'analyze_success')
      .map((e) => JSON.parse(e.props).counts_toward_stats);
    expect(flags.filter(Boolean)).toHaveLength(5);
    expect(flags).toHaveLength(7);
  });

  it('admin stats-health is admin-only', async () => {
    const { app } = setup();
    expect((await app.request('/api/admin/public-stats/health')).status).toBe(404);
  });
});
