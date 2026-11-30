import type { Analytics } from './analytics/analytics.ts';
import { MemoryAnalytics } from './analytics/memory.ts';
import { env } from './config.ts';
import type { GithubClient } from './integrations/github.ts';
import { createGithubClient } from './integrations/github.ts';
import type { RegistryClient } from './integrations/registries.ts';
import { createRegistryClient } from './integrations/registries.ts';
import { MetricsService } from './metrics/service.ts';
import type { EventSink } from './metrics/sink.ts';
import { BufferedSink } from './metrics/sink.ts';
import { MemorySink } from './metrics/sink-memory.ts';
import { PubSubPublisher } from './metrics/sink-pubsub.ts';
import { FirestoreStore } from './store/firestore.ts';
import { MemoryStore } from './store/memory.ts';
import type { Store } from './store/store.ts';

export interface Deps {
  store: Store;
  sink: EventSink;
  metrics: MetricsService;
  /** Mutable runtime facts (e.g. last seen GitHub rate-limit headroom) for server-side metrics. */
  state: { githubRemaining?: number };
  analytics: Analytics;
  github: GithubClient;
  registry: RegistryClient;
  now: () => number;
}

export function createDeps(): Deps {
  // STORAGE=gcp: Firestore (state) + Pub/Sub (events). BigQuery analytics arrive in Phase 5.
  const store: Store = env.storage === 'gcp' ? new FirestoreStore() : new MemoryStore();
  const sink: EventSink =
    env.storage === 'gcp' ? new BufferedSink(new PubSubPublisher()) : new MemorySink();
  const state: Deps['state'] = {};
  return {
    store,
    sink,
    metrics: new MetricsService(sink, store, {
      enabledDefault: env.metricsEnabled,
      smokeSecret: env.smokeSecret,
    }),
    state,
    analytics: new MemoryAnalytics(),
    github: createGithubClient({
      token: env.githubToken,
      store,
      onRateLimit: (n) => {
        state.githubRemaining = n;
      },
    }),
    registry: createRegistryClient({ store }),
    now: Date.now,
  };
}
