export type Row = Record<string, unknown>;

/** Named, parameterized queries only (BigQuery in prod, in-memory in dev/tests). */
export interface Analytics {
  query(name: string, params?: Record<string, unknown>): Promise<Row[]>;
}
