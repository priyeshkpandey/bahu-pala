import type { PrCommit, PrFile, PrMeta } from '../../core/types.ts';
import { ApiError } from '../errors.ts';
import type { Store } from '../store/store.ts';

export interface PrRef {
  owner: string;
  repo: string;
  number: number;
}

export interface PullInfo {
  meta: PrMeta;
  body: string;
  changedFiles: number;
}

export interface GithubClient {
  getPull(ref: PrRef): Promise<PullInfo>;
  getFiles(ref: PrRef, changedFiles: number): Promise<{ files: PrFile[]; partial: boolean }>;
  getCommits(ref: PrRef): Promise<PrCommit[]>;
}

export interface GithubClientOptions {
  token?: string;
  store: Store;
  fetchImpl?: typeof fetch;
  maxFiles?: number;
  timeoutMs?: number;
  /** Called with x-ratelimit-remaining after each upstream response (for server-side metrics). */
  onRateLimit?: (remaining: number) => void;
}

const API = 'https://api.github.com';
const MAX_CACHE_BYTES = 900_000;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});
const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);
const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);

export function createGithubClient(opts: GithubClientOptions): GithubClient {
  const doFetch = opts.fetchImpl ?? fetch;
  const maxFiles = opts.maxFiles ?? 300;
  const timeoutMs = opts.timeoutMs ?? 8000;

  async function request(path: string): Promise<unknown> {
    const cacheKey = `gh:${path}`;
    const cached = await opts.store.getCache(cacheKey).catch(() => undefined);
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'bahu-pala',
    };
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    if (cached?.etag) headers['If-None-Match'] = cached.etag;

    let res: Response;
    try {
      res = await doFetch(`${API}${path}`, { headers, signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      throw new ApiError('UPSTREAM_ERROR', 'GitHub did not respond in time. Try again shortly.');
    }
    const remaining = Number(res.headers.get('x-ratelimit-remaining'));
    if (Number.isFinite(remaining) && res.headers.get('x-ratelimit-remaining') !== null) {
      opts.onRateLimit?.(remaining);
    }

    if (res.status === 304 && cached) return cached.body;
    if (res.ok) {
      const body: unknown = await res.json();
      const etag = res.headers.get('etag') ?? undefined;
      if (etag) {
        const size = JSON.stringify(body).length;
        if (size <= MAX_CACHE_BYTES)
          await opts.store.putCache(cacheKey, { etag, body }).catch(() => {});
      }
      return body;
    }
    if (res.status === 404 || res.status === 451 || res.status === 410) {
      throw new ApiError(
        'NOT_FOUND_OR_PRIVATE',
        'Pull request not found, or the repository is private. Only public repositories are supported.',
      );
    }
    if (res.status === 403 || res.status === 429) {
      const message = str(obj(await res.json().catch(() => ({}))).message).toLowerCase();
      const limited =
        remaining === 0 || res.headers.has('retry-after') || message.includes('rate limit');
      if (limited) {
        const reset = Number(res.headers.get('x-ratelimit-reset'));
        const retryAfter =
          Number(res.headers.get('retry-after')) ||
          (Number.isFinite(reset) && reset > 0
            ? Math.max(1, Math.ceil(reset - Date.now() / 1000))
            : 60);
        throw new ApiError(
          'GITHUB_RATE_LIMITED',
          'GitHub rate limit reached. Try again later.',
          Math.min(retryAfter, 3600),
        );
      }
      throw new ApiError(
        'NOT_FOUND_OR_PRIVATE',
        'GitHub denied access to this pull request. Only public repositories are supported.',
      );
    }
    throw new ApiError('UPSTREAM_ERROR', 'GitHub returned an unexpected response.');
  }

  const base = (r: PrRef) =>
    `/repos/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.repo)}/pulls/${r.number}`;

  return {
    async getPull(ref) {
      const p = obj(await request(base(ref)));
      const head = obj(p.head);
      const user = obj(p.user);
      return {
        meta: {
          owner: ref.owner,
          repo: ref.repo,
          number: ref.number,
          title: str(p.title),
          authorLogin: str(user.login),
          authorType: str(user.type, 'User'),
          headRef: str(head.ref),
          baseRef: str(obj(p.base).ref),
          headSha: str(head.sha),
          draft: Boolean(p.draft),
        },
        body: str(p.body),
        changedFiles: num(p.changed_files),
      };
    },

    async getFiles(ref, changedFiles) {
      const files: PrFile[] = [];
      const pages = Math.ceil(maxFiles / 100);
      for (let page = 1; page <= pages; page++) {
        const batch = await request(`${base(ref)}/files?per_page=100&page=${page}`);
        if (!Array.isArray(batch)) break;
        for (const raw of batch) {
          const f = obj(raw);
          files.push({
            path: str(f.filename),
            status: str(f.status, 'modified') as PrFile['status'],
            additions: num(f.additions),
            deletions: num(f.deletions),
            patch: typeof f.patch === 'string' ? f.patch : undefined,
          });
        }
        if (batch.length < 100) break;
      }
      return {
        files: files.slice(0, maxFiles),
        partial: Math.max(changedFiles, files.length) > maxFiles,
      };
    },

    async getCommits(ref) {
      const list = await request(`${base(ref)}/commits?per_page=100`);
      if (!Array.isArray(list)) return [];
      return list.map((raw) => {
        const c = obj(raw);
        return {
          message: str(obj(c.commit).message),
          authorLogin: str(obj(c.author).login) || undefined,
        };
      });
    },
  };
}
