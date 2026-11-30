import type { EventRow, SinkTable } from './schema.ts';

/** Non-blocking by contract: write() must never throw or await network on the caller's path. */
export interface EventSink {
  write(rows: EventRow[], table?: SinkTable): void;
}
