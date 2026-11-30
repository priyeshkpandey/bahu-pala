/** Row shape for BigQuery `events` (field names = column names; see infra/bq/events.schema.json). */
export interface EventRow {
  id: string;
  ts: string;
  ts_client?: string | null;
  name: string;
  visitor_id?: string | null;
  session_id?: string | null;
  workflow_id?: string | null;
  seq?: number | null;
  path?: string | null;
  referrer_host?: string | null;
  utm?: string | null;
  tz?: string | null;
  locale?: string | null;
  device_class?: string | null;
  browser?: string | null;
  os?: string | null;
  viewport?: string | null;
  app_version?: string | null;
  report_id?: string | null;
  gpc?: boolean | null;
  exp_stats?: string | null;
  synthetic?: boolean | null;
  /** JSON-serialized string (BigQuery JSON column via Pub/Sub BigQuery subscription). */
  props?: string | null;
  [column: string]: unknown;
}

/** Which Pub/Sub topic / BigQuery table a row goes to. */
export type SinkTable = 'events' | 'review_items';
