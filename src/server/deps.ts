import type { Analytics } from './analytics/analytics.ts';
import { MemoryAnalytics } from './analytics/memory.ts';
import { env } from './config.ts';
import type { GithubClient } from './integrations/github.ts';
import { createGithubClient } from './integrations/github.ts';
import type { RegistryClient } from './integrations/registries.ts';
import { createRegistryClient } from './integrations/registries.ts';
import type { EventSink } from './metrics/sink.ts';
import { MemorySink } from './metrics/sink-memory.ts';
import { FirestoreStore } from './store/firestore.ts';
import { MemoryStore } from './store/memory.ts';
import type { Store } from './store/store.ts';

export interface Deps {
  store: Store;
  sink: EventSink;
  analytics: Analytics;
  github: GithubClient;
  registry: RegistryClient;
  now: () => number;
}

export function createDeps(): Deps {
  // STORAGE=gcp: Firestore for app state. Pub/Sub sink and BigQuery analytics arrive in Phases 4-5.
  const store: Store = env.storage === 'gcp' ? new FirestoreStore() : new MemoryStore();
  return {
    store,
    sink: new MemorySink(),
    analytics: new MemoryAnalytics(),
    github: createGithubClient({ token: env.githubToken, store }),
    registry: createRegistryClient({ store }),
    now: Date.now,
  };
}
