import { ApiError } from '../errors.ts';

export const PULLS_QUERY = `
query OpenPulls($owner: String!, $name: String!, $cursor: String, $first: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: $first, after: $cursor, orderBy: {field: UPDATED_AT, direction: DESC}) {
      totalCount
      pageInfo { endCursor hasNextPage }
      nodes {
        number title bodyText isDraft createdAt updatedAt additions deletions changedFiles
        headRefName headRefOid
        author { login __typename }
        labels(first: 5) { nodes { name } }
        reviewDecision
        reviews { totalCount }
        closingIssuesReferences { totalCount }
        recent: commits(last: 3) { totalCount nodes { commit { message } } }
        lastCommit: commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
        files(first: 100) { totalCount nodes { path additions deletions changeType } }
      }
    }
  }
  rateLimit { cost remaining resetAt }
}`;

export interface RawPull {
  number: number;
  title: string;
  bodyText: string;
  isDraft: boolean;
  createdAt: string;
  updatedAt: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  headRefName: string;
  headRefOid: string;
  author: { login: string; __typename: string } | null;
  labels: { nodes: Array<{ name: string }> };
  reviewDecision: string | null;
  reviews: { totalCount: number };
  closingIssuesReferences: { totalCount: number };
  recent: { totalCount: number; nodes: Array<{ commit: { message: string } }> };
  lastCommit: { nodes: Array<{ commit: { statusCheckRollup: { state: string } | null } }> };
  files: {
    totalCount: number;
    nodes: Array<{ path: string; additions: number; deletions: number; changeType: string }>;
  };
}

export interface PullPage {
  openTotal: number;
  hasNextPage: boolean;
  endCursor: string | null;
  pulls: RawPull[];
  rateLimit: { cost: number; remaining: number; resetAt: string };
}

export interface GraphqlClient {
  fetchPullPage(args: {
    owner: string;
    repo: string;
    cursor?: string | null;
    first?: number;
  }): Promise<PullPage>;
}

export interface GraphqlOptions {
  token?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  onRateLimit?: (remaining: number) => void;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});

export function createGraphqlClient(opts: GraphqlOptions): GraphqlClient {
  const doFetch = opts.fetchImpl ?? fetch;
  /** Heavy repositories can make GitHub time out (502) on 50 PRs x 100 files; retry once with half the page size. */
  const TRANSIENT = new Set(['UPSTREAM_ERROR']);
  return {
    async fetchPullPage(args) {
      const first = args.first ?? 50;
      try {
        return await fetchOnce({ ...args, first });
      } catch (e) {
        if (e instanceof ApiError && TRANSIENT.has(e.code) && first > 10) {
          return fetchOnce({ ...args, first: Math.max(10, Math.floor(first / 2)) });
        }
        throw e;
      }
    },
  };

  async function fetchOnce({
    owner,
    repo,
    cursor,
    first,
  }: {
    owner: string;
    repo: string;
    cursor?: string | null;
    first: number;
  }): Promise<PullPage> {
    {
      if (!opts.token)
        throw new ApiError('UPSTREAM_ERROR', 'Repository scans are not configured on this server.');
      let res: Response;
      try {
        res = await doFetch('https://api.github.com/graphql', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${opts.token}`,
            'Content-Type': 'application/json',
            'User-Agent': 'bahu-pala',
          },
          // owner/repo/cursor are ONLY ever passed as variables, never interpolated into the query text.
          body: JSON.stringify({
            query: PULLS_QUERY,
            variables: { owner, name: repo, cursor: cursor ?? null, first },
          }),
          signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
        });
      } catch {
        throw new ApiError('UPSTREAM_ERROR', 'GitHub did not respond in time. Try again shortly.');
      }
      if (res.status === 403 || res.status === 429) {
        throw new ApiError(
          'GITHUB_RATE_LIMITED',
          'GitHub rate limit reached. Try again later.',
          Number(res.headers.get('retry-after')) || 60,
        );
      }
      if (!res.ok) throw new ApiError('UPSTREAM_ERROR', 'GitHub returned an unexpected response.');
      const body = obj(await res.json().catch(() => ({})));
      const errors = Array.isArray(body.errors) ? (body.errors as Json[]) : [];
      const data = obj(body.data);
      const rl = obj(data.rateLimit);
      const rateLimit = {
        cost: Number(rl.cost ?? 0),
        remaining: Number(rl.remaining ?? Number.NaN),
        resetAt: String(rl.resetAt ?? ''),
      };
      if (Number.isFinite(rateLimit.remaining)) opts.onRateLimit?.(rateLimit.remaining);
      if (errors.some((e) => e.type === 'NOT_FOUND') || data.repository === null) {
        throw new ApiError(
          'NOT_FOUND_OR_PRIVATE',
          'Repository not found, or it is private. Only public repositories are supported.',
        );
      }
      if (errors.some((e) => e.type === 'RATE_LIMITED')) {
        throw new ApiError(
          'GITHUB_RATE_LIMITED',
          'GitHub rate limit reached. Try again later.',
          60,
        );
      }
      if (errors.length > 0)
        throw new ApiError('UPSTREAM_ERROR', 'GitHub could not return this repository.');
      const pr = obj(obj(data.repository).pullRequests);
      const info = obj(pr.pageInfo);
      return {
        openTotal: Number(pr.totalCount ?? 0),
        hasNextPage: Boolean(info.hasNextPage),
        endCursor: typeof info.endCursor === 'string' ? info.endCursor : null,
        pulls: Array.isArray(pr.nodes) ? (pr.nodes as RawPull[]).filter(Boolean) : [],
        rateLimit,
      };
    }
  }
}
