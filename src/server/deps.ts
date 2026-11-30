import type { Analytics } from './analytics/analytics.ts';
import { MemoryAnalytics } from './analytics/memory.ts';
import { env } from './config.ts';
import type { EventSink } from './metrics/sink.ts';
import { MemorySink } from './metrics/sink-memory.ts';
import { MemoryStore } from './store/memory.ts';
import type { Store } from './store/store.ts';

export interface Deps {
  store: Store;
  sink: EventSink;
  analytics: Analytics;
}

export function createDeps(): Deps {
  if (env.storage === 'gcp') {
    throw new Error('STORAGE=gcp is wired in Phase 2/4 (Firestore, Pub/Sub, BigQuery)');
  }
  return { store: new MemoryStore(), sink: new MemorySink(), analytics: new MemoryAnalytics() };
}
