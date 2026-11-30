import type { BufferOptions, Publisher } from './buffer.ts';
import { EventBuffer } from './buffer.ts';
import type { EventRow, SinkTable } from './schema.ts';

/** Non-blocking by contract: write() must never throw or await network on the caller's path. */
export interface EventSink {
  write(rows: EventRow[], table?: SinkTable): void;
  /** Flush pending rows (SIGTERM). Optional for in-memory sinks. */
  shutdown?(timeoutMs?: number): Promise<void>;
  /** Rows dropped (overflow / publish failures) since start. */
  droppedCount?(): number;
}

export class BufferedSink implements EventSink {
  readonly buffer: EventBuffer;
  constructor(publisher: Publisher, opts?: BufferOptions) {
    this.buffer = new EventBuffer(publisher, opts);
    this.buffer.start();
  }
  write(rows: EventRow[], table: SinkTable = 'events'): void {
    this.buffer.push(rows, table);
  }
  shutdown(timeoutMs?: number) {
    return this.buffer.shutdown(timeoutMs);
  }
  droppedCount() {
    return this.buffer.dropped;
  }
}
