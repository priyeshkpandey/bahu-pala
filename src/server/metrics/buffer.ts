import type { EventRow, SinkTable } from './schema.ts';

/** Async transport (Pub/Sub in prod). Only the buffer calls this, never a request handler. */
export interface Publisher {
  publish(rows: EventRow[], table: SinkTable): Promise<void>;
}

export interface BufferOptions {
  maxRows?: number;
  flushMs?: number;
  flushAt?: number;
  retries?: number;
  baseDelayMs?: number;
  onDrop?: (count: number) => void;
}

/**
 * Bounded in-process buffer. push() is O(n) array work and never throws or awaits; a timer drains
 * batches to the publisher with jittered retries. Rows beyond maxRows drop the oldest (counted).
 */
export class EventBuffer {
  private queues: Record<SinkTable, EventRow[]> = { events: [], review_items: [] };
  private timer?: ReturnType<typeof setInterval>;
  private flushing?: Promise<void>;
  dropped = 0;
  published = 0;

  constructor(
    private readonly publisher: Publisher,
    private readonly o: BufferOptions = {},
  ) {}

  private get maxRows() {
    return this.o.maxRows ?? 5000;
  }
  private get flushAt() {
    return this.o.flushAt ?? 100;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.flush(), this.o.flushMs ?? 1000);
    this.timer.unref?.();
  }

  push(rows: EventRow[], table: SinkTable = 'events'): void {
    try {
      const q = this.queues[table];
      q.push(...rows);
      const over = q.length - this.maxRows;
      if (over > 0) {
        q.splice(0, over);
        this.dropped += over;
        this.o.onDrop?.(over);
      }
      if (q.length >= this.flushAt) void this.flush();
    } catch {
      this.dropped += rows.length;
    }
  }

  get size(): number {
    return this.queues.events.length + this.queues.review_items.length;
  }

  /** Drains everything currently queued; concurrent calls share one run. */
  flush(): Promise<void> {
    this.flushing ??= this.drain().finally(() => {
      this.flushing = undefined;
    });
    return this.flushing;
  }

  private async drain(): Promise<void> {
    for (const table of ['events', 'review_items'] as const) {
      const q = this.queues[table];
      while (q.length > 0) {
        const batch = q.splice(0, this.flushAt);
        if (!(await this.send(batch, table))) {
          this.dropped += batch.length;
          this.o.onDrop?.(batch.length);
        } else {
          this.published += batch.length;
        }
      }
    }
  }

  private async send(rows: EventRow[], table: SinkTable): Promise<boolean> {
    const retries = this.o.retries ?? 3;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        await this.publisher.publish(rows, table);
        return true;
      } catch {
        if (attempt < retries) {
          const base = this.o.baseDelayMs ?? 100;
          await new Promise((r) => setTimeout(r, base * 2 ** attempt * (0.5 + Math.random())));
        }
      }
    }
    return false;
  }

  /** SIGTERM path: stop the timer and flush, bounded by timeoutMs. */
  async shutdown(timeoutMs = 8000): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await Promise.race([
      this.flush(),
      new Promise<void>((r) => setTimeout(r, timeoutMs).unref?.()),
    ]);
  }
}
