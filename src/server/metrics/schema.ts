/** Row shape for BigQuery `events` (field names = column names). Expanded in Phase 4. */
export interface EventRow {
  id: string;
  ts: string;
  name: string;
  props?: Record<string, unknown>;
  [column: string]: unknown;
}

/** Which Pub/Sub topic / BigQuery table a row goes to. */
export type SinkTable = 'events' | 'review_items';
