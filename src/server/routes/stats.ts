import type { Deps } from '../deps.ts';
import type { BaselineDoc, PublicStatsDoc } from '../stats/compute.ts';
import { computePublicStats } from '../stats/compute.ts';
import { MIN_SAMPLE } from '../stats/gates.ts';

const CACHE_MS = 5 * 60_000;
let cache: { at: number; body: unknown } | undefined;

const EMPTY = { tiles: {}, ticker: [], spark: [], total: { reports: 0, repos: 0 } };

/** What the home page receives: the stored doc minus admin-only health data, plus server time. */
export async function getPublicStats(deps: Deps): Promise<unknown> {
  const now = deps.now();
  if (cache && now - cache.at < CACHE_MS) return cache.body;
  const doc = (await deps.store.getStatsDoc('current').catch(() => undefined)) as
    | PublicStatsDoc
    | undefined;
  const { health: _health, ...pub } =
    doc ?? ({ ...EMPTY, generated_at: null } as unknown as PublicStatsDoc);
  const body = { ...pub, server_time: new Date(now).toISOString() };
  cache = { at: now, body };
  return body;
}

export const resetStatsCache = () => {
  cache = undefined;
};

/** Hourly job: recompute from BigQuery. On failure the previous document is kept (the page is never blanked). */
export async function refreshPublicStats(deps: Deps): Promise<{ ok: boolean }> {
  try {
    const previous = (await deps.store.getStatsDoc('current')) as PublicStatsDoc | undefined;
    const baseline = (await deps.store.getStatsDoc('baseline')) as BaselineDoc | undefined;
    const doc = await computePublicStats(deps.analytics, baseline, previous, deps.now());
    await deps.store.putStatsDoc('current', doc as unknown as Record<string, unknown>);
    resetStatsCache();
    return { ok: true };
  } catch {
    deps.metrics.emit('public_stats_failed', {});
    return { ok: false };
  }
}

/** Admin stats-health panel: last compute, per-tile state and live sample vs gate. */
export async function statsHealth(deps: Deps) {
  const doc = (await deps.store.getStatsDoc('current').catch(() => undefined)) as
    | PublicStatsDoc
    | undefined;
  const baseline = (await deps.store.getStatsDoc('baseline').catch(() => undefined)) as
    | BaselineDoc
    | undefined;
  return {
    generated_at: doc?.generated_at ?? null,
    computed_in_ms: doc?.health?.computed_in_ms ?? null,
    baseline: baseline ? { basis: baseline.basis, tiles: Object.keys(baseline.tiles) } : null,
    tiles: Object.fromEntries(
      Object.entries(MIN_SAMPLE).map(([id, min]) => [
        id,
        {
          state: doc?.tiles?.[id as keyof typeof doc.tiles]?.state ?? 'hidden',
          live_n: doc?.health?.live_n?.[id] ?? 0,
          min_sample: min,
          since: doc?.tiles?.[id as keyof typeof doc.tiles]?.since ?? null,
        },
      ]),
    ),
  };
}
