import type { DepRef } from '../../core/extract-deps.ts';
import { registryKey } from '../../core/extract-deps.ts';
import type { Ecosystem, RegistryResult } from '../../core/types.ts';
import type { Store } from '../store/store.ts';

export interface RegistryClient {
  lookup(deps: Pick<DepRef, 'ecosystem' | 'name'>[]): Promise<Record<string, RegistryResult>>;
}

export interface RegistryOptions {
  store: Store;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxLookups?: number;
  now?: () => number;
}

const NAME_RE: Record<Ecosystem, RegExp> = {
  npm: /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/,
  pypi: /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/,
  crates: /^[A-Za-z][\w-]*$/,
  go: /^[A-Za-z0-9][\w.-]*\.[\w.-]+\/[\w./~-]*$/,
};
const UNKNOWN: RegistryResult = { exists: 'unknown' };
const DAY_MS = 86_400_000;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});

export function createRegistryClient(opts: RegistryOptions): RegistryClient {
  const doFetch = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 1500;
  const maxLookups = opts.maxLookups ?? 40;

  async function get(url: string, accept = 'application/json') {
    const res = await doFetch(url, {
      headers: { Accept: accept, 'User-Agent': 'bahu-pala' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res;
  }

  async function npm(name: string): Promise<RegistryResult> {
    const enc = name.replace('/', '%2f');
    const res = await get(
      `https://registry.npmjs.org/${enc}`,
      'application/vnd.npm.install-v1+json',
    );
    if (res.status === 404) return { exists: false };
    if (!res.ok) return UNKNOWN;
    const doc = obj(await res.json());
    // Brand-new packages have few versions; only then fetch the (small) full doc and download counts.
    if (Object.keys(obj(doc.versions)).length > 5) return { exists: true };
    const [full, dl] = await Promise.all([
      get(`https://registry.npmjs.org/${enc}`)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      get(`https://api.npmjs.org/downloads/point/last-week/${enc}`)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ]);
    const created = obj(obj(full).time).created;
    const downloads = obj(dl).downloads;
    return {
      exists: true,
      createdAt: typeof created === 'string' ? created : undefined,
      weeklyDownloads: typeof downloads === 'number' ? downloads : undefined,
    };
  }

  async function pypi(name: string): Promise<RegistryResult> {
    const res = await get(`https://pypi.org/pypi/${name}/json`);
    if (res.status === 404) return { exists: false };
    if (!res.ok) return UNKNOWN;
    const releases = obj(obj(await res.json()).releases);
    let earliest: string | undefined;
    for (const files of Object.values(releases)) {
      if (!Array.isArray(files)) continue;
      for (const f of files) {
        const t = obj(f).upload_time_iso_8601;
        if (typeof t === 'string' && (!earliest || t < earliest)) earliest = t;
      }
    }
    return { exists: true, createdAt: earliest };
  }

  async function crates(name: string): Promise<RegistryResult> {
    const res = await get(`https://crates.io/api/v1/crates/${name}`);
    if (res.status === 404) return { exists: false };
    if (!res.ok) return UNKNOWN;
    const c = obj(obj(await res.json()).crate);
    const recent = c.recent_downloads;
    return {
      exists: true,
      createdAt: typeof c.created_at === 'string' ? c.created_at : undefined,
      weeklyDownloads: typeof recent === 'number' ? Math.round(recent / 13) : undefined,
    };
  }

  async function goProxy(name: string): Promise<RegistryResult> {
    const esc = name.replace(/[A-Z]/g, (m) => `!${m.toLowerCase()}`);
    const res = await get(`https://proxy.golang.org/${esc}/@latest`);
    if (res.status === 404 || res.status === 410) return { exists: false };
    return res.ok ? { exists: true } : UNKNOWN;
  }

  const impl: Record<Ecosystem, (n: string) => Promise<RegistryResult>> = {
    npm,
    pypi,
    crates,
    go: goProxy,
  };

  async function one(eco: Ecosystem, name: string): Promise<RegistryResult> {
    if (!NAME_RE[eco].test(name) || name.includes('..') || name.length > 214) return UNKNOWN;
    const key = `reg:${registryKey(eco, name)}`;
    const hit = await opts.store.getCache(key).catch(() => undefined);
    const now = (opts.now ?? Date.now)();
    if (hit && now - hit.fetchedAt < DAY_MS) return hit.body as RegistryResult;
    try {
      const result = await impl[eco](name);
      if (result.exists !== 'unknown')
        await opts.store.putCache(key, { body: result }, DAY_MS).catch(() => {});
      return result;
    } catch {
      return UNKNOWN; // timeout/network: never block the analysis
    }
  }

  return {
    async lookup(deps) {
      const unique = new Map<string, Pick<DepRef, 'ecosystem' | 'name'>>();
      for (const d of deps) unique.set(registryKey(d.ecosystem, d.name), d);
      const entries = [...unique.entries()];
      const out: Record<string, RegistryResult> = {};
      await Promise.all(
        entries.map(async ([key, d], i) => {
          out[key] = i < maxLookups ? await one(d.ecosystem, d.name) : UNKNOWN;
        }),
      );
      return out;
    },
  };
}
