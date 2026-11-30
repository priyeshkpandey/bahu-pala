import type { Analytics, Row } from '../analytics/analytics.ts';
import type { TileId, TileState } from './gates.ts';
import { MIN_SAMPLE, tileState } from './gates.ts';

export interface Tile {
  state: TileState;
  /** Source of the number: live data or the pre-launch benchmark. Never mixed. */
  value?: Record<string, unknown>;
  n?: number;
  /** Human text such as "last 30 days". */
  window?: string;
  since?: string;
  /** Baseline only: "benchmark of N public PRs (Nov 2026)". */
  basis?: string;
}

export interface TickerEntry {
  language: string;
  size: string;
  band: string;
}

export interface PublicStatsDoc {
  generated_at: string;
  tiles: Partial<Record<TileId, Tile>>;
  ticker: TickerEntry[];
  /** Daily analysis counts for the last 7 days (oldest first), when >= 7 days have data. */
  spark: number[];
  total: { reports: number; repos: number };
  /** For the admin stats-health panel (counts only). */
  health: { live_n: Record<string, number>; computed_in_ms: number };
}

/** Baseline tiles from the benchmark corpus (state=baseline, values + basis label only). */
export type BaselineDoc = {
  generated_at?: string;
  basis: string;
  tiles: Partial<Record<TileId, Pick<Tile, 'value' | 'n' | 'window'>>>;
};

const WINDOWS: Partial<Record<TileId, string>> = {
  S6: 'last 7 days',
  S7: 'last 24 hours',
  S8: 'last 90 days',
};
const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v ?? 0) || 0);
const r1 = (x: number) => Math.round(x * 10) / 10;
const sizeBand = (loc: number) =>
  loc <= 50 ? 'small' : loc <= 200 ? 'medium' : loc <= 1000 ? 'large' : 'very large';
const one = (rows: Row[]): Row => rows[0] ?? {};

/**
 * Computes `publicStats/current` from BigQuery. Counts only: no repository, owner, author or package names ever enter
 * this document (phantom dependencies are published as a count; names would invite slopsquatting).
 */
export async function computePublicStats(
  analytics: Analytics,
  baseline: BaselineDoc | undefined,
  previous: PublicStatsDoc | undefined,
  now: number,
): Promise<PublicStatsDoc> {
  const t0 = performance.now();
  const [core, hist, pulse, top, totals, ticker] = await Promise.all([
    analytics.query('public.core', {}),
    analytics.query('public.hist', {}),
    analytics.query('public.pulse', {}),
    analytics.query('public.top_check', {}),
    analytics.query('public.totals', {}),
    analytics.query('public.ticker', {}),
  ]);
  const c = one(core);
  const tiles: PublicStatsDoc['tiles'] = {};
  const liveN: Record<string, number> = {};
  const since = c.since ? String(c.since).slice(0, 10) : undefined;
  const set = (id: TileId, n: number, live: Record<string, unknown> | undefined) => {
    liveN[id] = n;
    const base = baseline?.tiles[id];
    const state = tileState(id, n, Boolean(base?.value), previous?.tiles[id]?.state);
    if (state === 'live' && live)
      tiles[id] = {
        state,
        value: live,
        n,
        window: WINDOWS[id] ?? 'last 30 days',
        since,
      };
    else if (state === 'live' && previous?.tiles[id]?.state === 'live')
      tiles[id] = previous.tiles[id]; // hysteresis with no fresh value
    else if (state === 'baseline' && base)
      tiles[id] = {
        state,
        value: base.value,
        n: base.n,
        window: base.window,
        basis: baseline?.basis,
      };
    else tiles[id] = { state: 'hidden' };
  };

  const pct = (a: unknown, b: unknown) => (num(b) > 0 ? r1((num(a) / num(b)) * 100) : 0);
  set('S1', Math.min(num(c.n_ai), num(c.n_other)), {
    ai_pct: pct(c.gap_ai, c.n_ai),
    other_pct: pct(c.gap_other, c.n_other),
    n_ai: num(c.n_ai),
    n_other: num(c.n_other),
  });
  set('S2', num(c.n_top3), { median_pct: r1(num(c.top3_median) * 100), n: num(c.n_top3) });
  set('S3', num(c.phantom_deps), { count: num(c.phantom_deps), reports: num(c.phantom_reports) });
  set('S4', num(c.secrets), { count: num(c.secrets), reports: num(c.secret_reports) });
  const buckets = Array.from({ length: 10 }, (_, i) =>
    num(hist.find((h) => num(h.bucket) === i)?.n),
  );
  set('S5', num(c.n), {
    median: num(c.score_median),
    median_ai: c.score_median_ai === null ? null : num(c.score_median_ai),
    median_other: c.score_median_other === null ? null : num(c.score_median_other),
    hist: buckets,
  });

  const t = one(top);
  set('S6', num(t.total), { check: String(t.check_id ?? ''), pct: pct(t.fired, t.total) });

  const days = pulse.map((p) => num(p.n));
  const today = num(pulse.reduce((n, p) => n + num(p.last24h), 0));
  const lastTs = pulse
    .map((p) => String(p.last_ts ?? ''))
    .sort()
    .at(-1);
  const minutesAgo = lastTs ? Math.max(0, Math.round((now - Date.parse(lastTs)) / 60_000)) : null;
  set('S7', today, { today, last_minutes_ago: minutesAgo });

  const tot = one(totals);
  set('S8', num(tot.reports), { reports: num(tot.reports), repos: num(tot.repos) });

  const tick = ticker.map((x) => ({
    language: String(x.language ?? 'other'),
    size: sizeBand(num(x.loc)),
    band: String(x.band ?? 'Low'),
  }));
  liveN.S9 = today;
  const ticker9 = today >= MIN_SAMPLE.S9 ? tick : [];
  tiles.S9 = ticker9.length
    ? { state: 'live', n: today, window: 'last 24 hours' }
    : { state: 'hidden' };

  return {
    generated_at: new Date(now).toISOString(),
    tiles,
    ticker: ticker9,
    spark: days.length >= 7 ? days.slice(-7) : [],
    total: { reports: num(tot.reports), repos: num(tot.repos) },
    health: { live_n: liveN, computed_in_ms: Math.round(performance.now() - t0) },
  };
}
