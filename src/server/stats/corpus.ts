import type { Report } from '../../core/types.ts';
import type { BaselineDoc } from './compute.ts';
import { MIN_SAMPLE } from './gates.ts';

export interface CorpusEntry {
  ai: boolean;
  report: Report;
}

const median = (xs: number[]): number | null => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
};
const r1 = (x: number) => Math.round(x * 10) / 10;
const pct = (a: number, b: number) => (b > 0 ? r1((a / b) * 100) : 0);

/**
 * Aggregates a benchmark corpus (same engine as live analyses) into baseline tiles. Aggregates only:
 * no repository, owner, author or package names are kept.
 */
export function aggregateCorpus(entries: CorpusEntry[], dateLabel: string): BaselineDoc {
  const ai = entries.filter((e) => e.ai);
  const other = entries.filter((e) => !e.ai);
  const gap = (xs: CorpusEntry[]) =>
    xs.filter((e) => e.report.findings.some((f) => f.checkId === 'C2' && f.points > 0)).length;
  const top3 = entries.map((e) => e.report.top3RiskShare).filter((x): x is number => x !== null);
  const scores = entries.map((e) => e.report.score);
  const hist = Array.from(
    { length: 10 },
    (_, i) => scores.filter((s) => Math.min(Math.floor(s / 10), 9) === i).length,
  );
  const phantom = entries.reduce(
    (n, e) =>
      n + e.report.findings.filter((f) => f.checkId === 'C4' && f.severity === 'critical').length,
    0,
  );
  const secrets = entries.reduce(
    (n, e) =>
      n + e.report.findings.filter((f) => f.checkId === 'C5' && f.severity === 'critical').length,
    0,
  );
  const fired = new Map<string, number>();
  for (const e of entries)
    for (const c of new Set(e.report.findings.filter((f) => f.points > 0).map((f) => f.checkId)))
      fired.set(c, (fired.get(c) ?? 0) + 1);
  const topCheck = [...fired].sort((a, b) => b[1] - a[1])[0];

  const med = (xs: CorpusEntry[]) => median(xs.map((e) => e.report.score));
  const all: BaselineDoc['tiles'] = {
    S1: {
      value: {
        ai_pct: pct(gap(ai), ai.length),
        other_pct: pct(gap(other), other.length),
        n_ai: ai.length,
        n_other: other.length,
      },
      n: Math.min(ai.length, other.length),
      window: 'benchmark',
    },
    S2: {
      value: { median_pct: r1((median(top3) ?? 0) * 100), n: top3.length },
      n: top3.length,
      window: 'benchmark',
    },
    S3: {
      value: {
        count: phantom,
        reports: entries.filter((e) =>
          e.report.findings.some((f) => f.checkId === 'C4' && f.severity === 'critical'),
        ).length,
      },
      n: phantom,
      window: 'benchmark',
    },
    S4: {
      value: {
        count: secrets,
        reports: entries.filter((e) =>
          e.report.findings.some((f) => f.checkId === 'C5' && f.severity === 'critical'),
        ).length,
      },
      n: secrets,
      window: 'benchmark',
    },
    S5: {
      value: { median: med(entries) ?? 0, median_ai: med(ai), median_other: med(other), hist },
      n: entries.length,
      window: 'benchmark',
    },
    ...(topCheck
      ? {
          S6: {
            value: { check: topCheck[0], pct: pct(topCheck[1], entries.length) },
            n: entries.length,
            window: 'benchmark',
          },
        }
      : {}),
  };
  // Baseline tiles obey the SAME minimum samples as live tiles: a benchmark that found no phantom dependencies
  // must not publish "0 dependencies" (we never show a zero or a statistic from a thin sample).
  const tiles: BaselineDoc['tiles'] = {};
  for (const [id, tile] of Object.entries(all) as Array<
    [keyof typeof all, NonNullable<(typeof all)[keyof typeof all]>]
  >) {
    if ((tile.n ?? 0) >= MIN_SAMPLE[id]) tiles[id] = tile;
  }
  return {
    generated_at: new Date().toISOString(),
    basis: `benchmark of ${entries.length} public PRs (${dateLabel})`,
    tiles,
  };
}
