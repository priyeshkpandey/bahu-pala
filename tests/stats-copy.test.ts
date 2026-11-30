import { describe, expect, it } from 'vitest';
import { analyzePr } from '../src/core/analyze.ts';
import { aggregateCorpus } from '../src/server/stats/corpus.ts';
import { fmtCount, STAT_COPY } from '../src/web/copy.ts';
import { addPatch, ctx, file, pr } from './core/helpers.ts';

describe('stat tile copy templates (snapshot)', () => {
  it('renders every template from sample values', () => {
    expect({
      S1: STAT_COPY.S1({ ai_pct: 34.2, other_pct: 20.5 }),
      S2: STAT_COPY.S2({ median_pct: 62 }),
      S3: STAT_COPY.S3({ count: 37 }),
      S4: STAT_COPY.S4({ count: 1284 }),
      S5: STAT_COPY.S5({ median: 31, median_ai: 44, median_other: 27 }),
      S5_noSplit: STAT_COPY.S5({ median: 31, median_ai: null, median_other: null }),
      S6: STAT_COPY.S6({ check: 'C2', pct: 30 }),
      S7: STAT_COPY.S7({ today: 212, last_minutes_ago: 4 }),
      S8: STAT_COPY.S8({ reports: 1284, repos: 311 }),
      ticker: STAT_COPY.ticker({ size: 'large', language: 'python', band: 'High' }),
      cta0: STAT_COPY.cta(0),
      cta37: STAT_COPY.cta(37),
    }).toMatchSnapshot();
  });
  it('formats counts: exact below 1,000, then 1.2k+', () => {
    expect([0, 999, 1000, 1234, 12_999, 15_000].map(fmtCount)).toEqual([
      '0',
      '999',
      '1k+',
      '1.2k+',
      '12.9k+',
      '15k+',
    ]);
  });
});

describe('benchmark corpus aggregation', () => {
  const rep = (
    files: ReturnType<typeof file>[],
    body = 'Fixes #1 with a detailed description here.',
  ) => analyzePr(pr(files, { body }), ctx());
  it('computes baseline tiles from engine reports, with a basis label, and keeps no names', () => {
    const noTests = rep([file('src/a.ts'), file('src/b.ts')]);
    const withTests = rep([file('src/a.ts'), file('src/a.test.ts')]);
    const secret = rep([file('src/k.ts', addPatch([`const k = "AKIA${'ABCDEFGHIJKLMNOP'}"`]))]);
    const doc = aggregateCorpus(
      [
        { ai: true, report: noTests },
        { ai: true, report: secret },
        { ai: false, report: withTests },
        { ai: false, report: noTests },
      ],
      'Dec 2026',
    );
    expect(doc.basis).toBe('benchmark of 4 public PRs (Dec 2026)');
    expect(doc.tiles).toEqual({}); // 4 PRs is below every minimum sample: nothing is published
    const many = Array.from({ length: 60 }, (_, i) => ({
      ai: i % 2 === 0,
      report: i % 3 === 0 ? withTests : noTests,
    }));
    const big = aggregateCorpus(many, 'Dec 2026');
    expect(big.tiles.S1?.value).toMatchObject({ n_ai: 30, n_other: 30 });
    expect(big.tiles.S5?.value).toMatchObject({ hist: expect.any(Array) });
    expect((big.tiles.S5?.value?.hist as number[]).reduce((a, b) => a + b, 0)).toBe(60);
    expect(big.tiles.S3).toBeUndefined(); // zero phantom dependencies: no "0" tile
    expect(big.tiles.S4).toBeUndefined();
    const dump = JSON.stringify([doc, big, aggregateCorpus([{ ai: true, report: secret }], 'x')]);
    expect(dump).not.toMatch(/AKIA|\bo\/r\b|"owner"|"repo"|alice/);
    expect(big.tiles.S7).toBeUndefined(); // activity/total/ticker are live-only
  });
});
