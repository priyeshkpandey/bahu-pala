import { readFileSync } from 'node:fs';
import type { Analytics } from './analytics/analytics.ts';
import { BigQueryAnalytics } from './analytics/bigquery.ts';
import { MemoryAnalytics } from './analytics/memory.ts';
import { createAnthropicLlm } from './compare-llm/anthropic.ts';
import { createFireworksLlm } from './compare-llm/fireworks.ts';
import { LlmRouter } from './compare-llm/router.ts';
import type { CompareLLM } from './compare-llm/types.ts';
import { env } from './config.ts';
import type { GithubClient } from './integrations/github.ts';
import { createGithubClient } from './integrations/github.ts';
import type { GraphqlClient } from './integrations/github-graphql.ts';
import { createGraphqlClient } from './integrations/github-graphql.ts';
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
  state: { githubRemaining?: number; graphqlRemaining?: number; graphqlAt?: number };
  analytics: Analytics;
  github: GithubClient;
  graphql: GraphqlClient;
  registry: RegistryClient;
  now: () => number;
  /** Comparison LLM router (admin-only background job). Absent in tests; disabled by default via flags. */
  llm?: LlmRouter;
}

export function createDeps(): Deps {
  // STORAGE=gcp: Firestore (state) + Pub/Sub (events). BigQuery analytics arrive in Phase 5.
  const store: Store = env.storage === 'gcp' ? new FirestoreStore() : new MemoryStore();
  const sink: EventSink =
    env.storage === 'gcp' ? new BufferedSink(new PubSubPublisher()) : new MemorySink();
  const state: Deps['state'] = {};
  // Dev only: load the stub baseline (clearly labelled "not real data") so the stats UI can be exercised without a corpus.
  if (env.storage === 'memory') {
    try {
      void store.putStatsDoc(
        'baseline',
        JSON.parse(readFileSync('benchmark/corpus-stats.stub.json', 'utf8')),
      );
    } catch {
      // no stub file: fine
    }
  }
  const providers = new Map<string, CompareLLM>();
  const resolve = (name: string): CompareLLM | undefined => {
    const cached = providers.get(name);
    if (cached) return cached;
    let impl: CompareLLM | undefined;
    if (name.startsWith('anthropic:') && env.anthropicApiKey)
      impl = createAnthropicLlm({
        apiKey: env.anthropicApiKey,
        model: name.slice('anthropic:'.length),
      });
    else if (name.startsWith('fireworks:') && env.fireworksApiKey)
      impl = createFireworksLlm({
        apiKey: env.fireworksApiKey,
        slug: name.slice('fireworks:'.length),
      });
    if (impl) providers.set(name, impl);
    return impl;
  };
  const metricsRef: { m?: MetricsService } = {};
  const llm = new LlmRouter({
    store,
    now: Date.now,
    resolve,
    emit: (n, p, x) => metricsRef.m?.emit(n, p, x),
  });
  const metrics = new MetricsService(sink, store, {
    enabledDefault: env.metricsEnabled,
    smokeSecret: env.smokeSecret,
  });
  metricsRef.m = metrics;
  return {
    llm,
    store,
    sink,
    metrics: new MetricsService(sink, store, {
      enabledDefault: env.metricsEnabled,
      smokeSecret: env.smokeSecret,
    }),
    state,
    analytics:
      env.storage === 'gcp'
        ? new BigQueryAnalytics({ project: env.gcpProject, dataset: env.bqDataset })
        : new MemoryAnalytics(),
    github: createGithubClient({
      token: env.githubToken,
      store,
      onRateLimit: (n) => {
        state.githubRemaining = n;
      },
    }),
    graphql: createGraphqlClient({
      token: env.githubToken,
      onRateLimit: (n) => {
        state.graphqlRemaining = n;
        state.graphqlAt = Date.now();
      },
    }),
    registry: createRegistryClient({ store }),
    now: Date.now,
  };
}
