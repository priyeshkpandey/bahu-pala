import { BigQuery } from '@google-cloud/bigquery';
import type { Analytics, Row } from './analytics.ts';
import { QUERIES } from './queries.ts';

const MAX_BYTES = '1073741824'; // 1 GB cap on every query

export interface BigQueryOptions {
  project: string;
  dataset: string;
  location?: string;
}

/** Identifiers come from trusted config only, never from requests. */
const ident = (s: string) => {
  if (!/^[A-Za-z0-9_-]+$/.test(s)) throw new Error('invalid identifier');
  return s;
};

export class BigQueryAnalytics implements Analytics {
  private bq: BigQuery;
  private sql = new Map<string, string>();

  constructor(
    private readonly o: BigQueryOptions,
    bq?: BigQuery,
  ) {
    this.bq = bq ?? new BigQuery({ projectId: o.project });
    const t = (n: string) => `\`${ident(o.project)}.${ident(o.dataset)}.${n}\``;
    const subs: Record<string, string> = {
      '${EVENTS}': t('events'),
      '${EVENTS_DEDUP}': t('events_dedup'),
      '${ROLLUPS}': t('daily_rollups'),
      '${REVIEW_LATEST}': t('review_items_latest'),
    };
    for (const [name, def] of Object.entries(QUERIES)) {
      let s = def.sql;
      for (const [k, v] of Object.entries(subs)) s = s.split(k).join(v);
      this.sql.set(name, s);
    }
  }

  private prepare(name: string, params: Record<string, unknown>) {
    const def = QUERIES[name];
    const sql = this.sql.get(name);
    if (!def || !sql) throw new Error(`unknown query: ${name}`);
    const values: Record<string, unknown> = {};
    for (const [k, type] of Object.entries(def.params)) {
      if (!(k in params)) throw new Error(`missing param ${k} for ${name}`);
      const v = params[k];
      // NOTE: passing `types` with plain strings silently drops DATE values (NULL => empty results),
      // so DATE params are wrapped explicitly and types are inferred for the rest.
      if (type === 'DATE') {
        if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v))
          throw new Error(`invalid DATE param ${k}`);
        values[k] = this.bq.date(v);
      } else if (type === 'BOOL') values[k] = v === true;
      else if (type === 'STRING') values[k] = String(v ?? '');
      else values[k] = Number(v);
    }
    return { sql, values };
  }

  /** Validates the query with a BigQuery dry run; returns bytes it would process. */
  async dryRun(name: string, params: Record<string, unknown>): Promise<number> {
    const { sql, values } = this.prepare(name, params);
    const [job] = await this.bq.createQueryJob({
      query: sql,
      params: values,
      parameterMode: 'named',
      dryRun: true,
      location: this.o.location ?? 'US',
    });
    return Number(job.metadata?.statistics?.totalBytesProcessed ?? 0);
  }

  async query(name: string, params: Record<string, unknown> = {}): Promise<Row[]> {
    const { sql, values } = this.prepare(name, params);
    const [job] = await this.bq.createQueryJob({
      query: sql,
      params: values,
      parameterMode: 'named',
      location: this.o.location ?? 'US',
      maximumBytesBilled: MAX_BYTES,
      useLegacySql: false,
    });
    const [rows] = await job.getQueryResults();
    return (rows as Row[]).map(normalize);
  }
}

/** BigQuery wrapper types (date/timestamp/numeric) -> plain JSON values. */
function normalize(row: Row): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) {
    if (v && typeof v === 'object' && 'value' in (v as object))
      out[k] = (v as { value: unknown }).value;
    else out[k] = v;
  }
  return out;
}
