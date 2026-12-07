import { readFileSync } from 'node:fs';
import { MemoryAnalytics } from '../../src/server/analytics/memory.ts';
import { createApp } from '../../src/server/app.ts';
import type { Deps } from '../../src/server/deps.ts';
import { createGithubClient } from '../../src/server/integrations/github.ts';
import { createGraphqlClient } from '../../src/server/integrations/github-graphql.ts';
import { createRegistryClient } from '../../src/server/integrations/registries.ts';
import { MetricsService } from '../../src/server/metrics/service.ts';
import type { EventSink } from '../../src/server/metrics/sink.ts';
import { MemorySink } from '../../src/server/metrics/sink-memory.ts';
import { MemoryStore } from '../../src/server/store/memory.ts';

export const fixture = (name: string) =>
  JSON.parse(
    readFileSync(new URL(`../fixtures/github/${name}.json`, import.meta.url), 'utf8'),
  ) as any;

export interface FakeNet {
  calls: string[];
  /** path (after api.github.com) -> response; function form for dynamic replies */
  github: Map<string, (req: { ifNoneMatch?: string }) => Response>;
  registry: Map<string, () => Response | Promise<Response>>;
  /** Handler for POST /graphql; receives the query variables. */
  gql?: (vars: { owner: string; name: string; cursor: string | null; first: number }) => Response;
  fetch: typeof fetch;
}

export const json = (body: unknown, init: ResponseInit & { etag?: string } = {}) =>
  new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: {
      'content-type': 'application/json',
      ...(init.etag ? { etag: init.etag } : {}),
      ...(init.headers as object),
    },
  });

export function fakeNet(): FakeNet {
  const net: FakeNet = {
    calls: [],
    github: new Map(),
    registry: new Map(),
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      net.calls.push(url.host + url.pathname + url.search);
      if (url.host === 'api.github.com' && url.pathname === '/graphql') {
        const vars = JSON.parse(String((init as RequestInit).body)).variables;
        return net.gql ? net.gql(vars) : json({ message: 'no gql handler' }, { status: 500 });
      }
      if (url.host === 'api.github.com') {
        const h = net.github.get(url.pathname + url.search);
        if (!h) return json({ message: 'Not Found' }, { status: 404 });
        const inm = (init?.headers as Record<string, string> | undefined)?.['If-None-Match'];
        return h({ ifNoneMatch: inm });
      }
      const r = net.registry.get(url.host + url.pathname);
      if (!r) return json({}, { status: 404 });
      const pending = Promise.resolve(r());
      const signal = init?.signal;
      if (!signal) return pending;
      // Like real fetch, honor AbortSignal (timeouts).
      return Promise.race([
        pending,
        new Promise<Response>((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
        ),
      ]);
    }) as typeof fetch,
  };
  return net;
}

/** Serves a captured real PR (pulls/N, files, commits) under the fake GitHub. */
export function serveFixture(
  net: FakeNet,
  owner: string,
  repo: string,
  n: number,
  name: string,
  opts: { files?: unknown; sha?: string } = {},
) {
  const base = `/repos/${owner}/${repo}/pulls/${n}`;
  const pull = fixture(name);
  if (opts.sha) pull.head.sha = opts.sha;
  net.github.set(base, () => json(pull, { etag: `"pull-${pull.head.sha}"` }));
  net.github.set(`${base}/files?per_page=100&page=1`, () =>
    json(opts.files ?? fixture(`${name}.files`), { etag: '"files"' }),
  );
  net.github.set(`${base}/commits?per_page=100`, () => json(fixture(`${name}.commits`)));
}

export function makeDeps(
  net: FakeNet,
  clock = { t: Date.parse('2026-11-30T12:00:00Z') },
  sinkOverride?: EventSink,
) {
  const store = new MemoryStore(() => clock.t);
  const sink = sinkOverride ?? new MemorySink();
  const deps: Deps = {
    store,
    sink,
    metrics: new MetricsService(sink, store, {
      enabledDefault: true,
      now: () => clock.t,
      smokeSecret: 'smoke',
    }),
    state: {},
    analytics: new MemoryAnalytics(),
    github: createGithubClient({ token: 'test-token', store, fetchImpl: net.fetch }),
    graphql: createGraphqlClient({
      token: 'test-token',
      fetchImpl: net.fetch,
      onRateLimit: (n) => {
        deps.state.graphqlRemaining = n;
        deps.state.graphqlAt = clock.t;
      },
    }),
    registry: createRegistryClient({ store, fetchImpl: net.fetch, now: () => clock.t }),
    now: () => clock.t,
  };
  return { deps, store, app: createApp(deps), clock };
}

export const post = (app: ReturnType<typeof createApp>, url: string, ip = '1.1.1.1') =>
  app.request('/api/analyze', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify({ url }),
  });

/** Serves a captured review fixture (tests/fixtures/reviews) as a full fake GitHub PR incl. reviews and comments. */
export function serveReviewFixture(
  net: FakeNet,
  owner: string,
  repo: string,
  n: number,
  fixtureFile: string,
  opts: { commentCount?: number } = {},
) {
  const raw = JSON.parse(
    readFileSync(new URL(`../fixtures/reviews/${fixtureFile}.json`, import.meta.url), 'utf8'),
  );
  const base = `/repos/${owner}/${repo}`;
  const pull = {
    number: n,
    title: raw.pull.title,
    body: raw.pull.body,
    user: raw.pull.user,
    head: raw.pull.head,
    base: raw.pull.base,
    draft: false,
    changed_files: raw.files.length,
    comments: opts.commentCount !== undefined ? opts.commentCount : raw.pull.comments,
    review_comments: opts.commentCount !== undefined ? 0 : raw.pull.review_comments,
  };
  net.github.set(`${base}/pulls/${n}`, () => json(pull, { etag: `"p${pull.comments}"` }));
  net.github.set(`${base}/pulls/${n}/files?per_page=100&page=1`, () => json(raw.files));
  net.github.set(`${base}/pulls/${n}/commits?per_page=100`, () =>
    json(
      raw.commits.map((c: any) => ({ sha: 'x', commit: { message: c.message }, author: c.author })),
    ),
  );
  net.github.set(`${base}/pulls/${n}/reviews?per_page=100&page=1`, () =>
    json(
      raw.reviews.map((r: any) => ({
        id: r.id,
        user: r.user,
        state: r.state,
        body: r.body,
        commit_id: r.commit_id,
        author_association: r.author_association,
      })),
    ),
  );
  net.github.set(`${base}/pulls/${n}/comments?per_page=100&page=1`, () =>
    json(raw.inline.map((i: any) => ({ ...i, user: i.user }))),
  );
  net.github.set(`${base}/issues/${n}/comments?per_page=100&page=1`, () => json(raw.issue));
  return raw;
}
