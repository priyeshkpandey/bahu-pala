import { BigQuery } from '@google-cloud/bigquery';
import { describe, expect, it } from 'vitest';
import { BigQueryAnalytics } from '../../src/server/analytics/bigquery.ts';
import { QUERIES, VIEWS } from '../../src/server/analytics/queries.ts';

function stub() {
  const calls: Array<Record<string, unknown>> = [];
  const real = new BigQuery({ projectId: 'p' });
  const bq = {
    date: (v: string) => real.date(v),
    createQueryJob: async (opts: Record<string, unknown>) => {
      calls.push(opts);
      return [
        {
          metadata: { statistics: { totalBytesProcessed: '42' } },
          getQueryResults: async () => [
            [{ n: { value: '5' }, day: { value: '2026-11-30' }, x: 1 }],
          ],
        },
      ];
    },
  } as unknown as BigQuery;
  return { calls, analytics: new BigQueryAnalytics({ project: 'my-proj', dataset: 'my_ds' }, bq) };
}

describe('BigQueryAnalytics', () => {
  it('passes DATE params as BigQueryDate objects (plain strings + types silently become NULL)', async () => {
    const { calls, analytics } = stub();
    await analytics.query('overview.daily', {
      from: '2026-11-01',
      to: '2026-11-10',
      synth: false,
      ignored: 'x',
    });
    const p = calls[0]?.params as Record<string, { value?: string }>;
    expect(p.from?.value).toBe('2026-11-01');
    expect(p.to?.value).toBe('2026-11-10');
    expect((p as Record<string, unknown>).synth).toBe(false);
    expect(Object.keys(p).sort()).toEqual(['from', 'synth', 'to']); // unknown params are not forwarded
    expect(calls[0]).not.toHaveProperty('types');
  });

  it('caps bytes billed on every query, substitutes only trusted identifiers, and unwraps results', async () => {
    const { calls, analytics } = stub();
    const rows = await analytics.query('cost.names', {
      from: '2026-11-01',
      to: '2026-11-10',
      synth: true,
    });
    expect(calls[0]?.maximumBytesBilled).toBe('1073741824');
    expect(String(calls[0]?.query)).toContain('`my-proj.my_ds.events`');
    expect(String(calls[0]?.query)).not.toContain('${');
    expect(rows).toEqual([{ n: '5', day: '2026-11-30', x: 1 }]);
  });

  it('rejects malformed dates, unknown queries and missing params; dry run reports bytes', async () => {
    const { analytics } = stub();
    await expect(
      analytics.query('overview.daily', {
        from: "2026-11-01'; DROP",
        to: '2026-11-10',
        synth: true,
      }),
    ).rejects.toThrow();
    await expect(analytics.query('nope', {})).rejects.toThrow('unknown query');
    await expect(analytics.query('overview.daily', { from: '2026-11-01' })).rejects.toThrow(
      'missing param',
    );
    expect(
      await analytics.dryRun('cost.names', { from: '2026-11-01', to: '2026-11-10', synth: true }),
    ).toBe(42);
  });

  it('every dashboard view maps to defined queries, and no SQL interpolates user input', () => {
    for (const subs of Object.values(VIEWS))
      for (const s of subs) expect(QUERIES[s], s).toBeDefined();
    for (const [name, def] of Object.entries(QUERIES)) {
      const used = [...def.sql.matchAll(/@(\w+)/g)].map((m) => m[1]);
      for (const u of used) expect(Object.keys(def.params), `${name} uses @${u}`).toContain(u);
      expect(def.sql, name).not.toMatch(/\$\{(?!EVENTS|EVENTS_DEDUP|ROLLUPS|REVIEW_LATEST)/);
    }
  });
});
