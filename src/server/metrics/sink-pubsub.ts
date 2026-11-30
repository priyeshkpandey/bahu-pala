import { PubSub } from '@google-cloud/pubsub';
import type { Publisher } from './buffer.ts';
import type { EventRow, SinkTable } from './schema.ts';

const TOPICS: Record<SinkTable, string> = { events: 'events', review_items: 'review-items' };

/** Publishes JSON rows (field names = BigQuery columns) to Pub/Sub; a BigQuery subscription lands them. */
export class PubSubPublisher implements Publisher {
  private topics = new Map<SinkTable, ReturnType<PubSub['topic']>>();
  constructor(private readonly pubsub = new PubSub()) {}

  private topic(table: SinkTable) {
    let t = this.topics.get(table);
    if (!t) {
      t = this.pubsub.topic(TOPICS[table], {
        batching: { maxMessages: 100, maxMilliseconds: 1000 },
      });
      this.topics.set(table, t);
    }
    return t;
  }

  async publish(rows: EventRow[], table: SinkTable): Promise<void> {
    const topic = this.topic(table);
    await Promise.all(
      rows.map((r) => topic.publishMessage({ data: Buffer.from(JSON.stringify(r)) })),
    );
  }
}
