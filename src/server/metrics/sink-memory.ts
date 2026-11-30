import type { EventRow, SinkTable } from './schema.ts';
import type { EventSink } from './sink.ts';

export class MemorySink implements EventSink {
  readonly rows: Record<SinkTable, EventRow[]> = { events: [], review_items: [] };

  write(rows: EventRow[], table: SinkTable = 'events'): void {
    try {
      this.rows[table].push(...rows);
    } catch {
      // metrics must never throw into the request path
    }
  }
}
