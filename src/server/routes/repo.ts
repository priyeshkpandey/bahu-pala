import { createHmac, timingSafeEqual } from 'node:crypto';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import { parseGithubUrl } from '../../core/parse-url.ts';
import { triagePr } from '../../core/triage.ts';
import type { TriageRow } from '../../core/types.ts';
import { env } from '../config.ts';
import type { Deps } from '../deps.ts';
import { ApiError } from '../errors.ts';
import { toTriageSource } from '../integrations/scan-mapper.ts';
import type { ScanDoc } from '../store/store.ts';

const CAP = 200; // most recently updated open PRs
const PAGE = 50;
const REUSE_MS = 10 * 60_000;
const TTL_MS = 7 * 86_400_000;
const BUDGET_START_MIN = 1000;
const BUDGET_PAGE_MIN = 200;

const BodySchema = z.object({ url: z.string().max(300) });

export interface ScanResponse {
  id: string;
  owner: string;
  repo: string;
  open_total: number;
  scanned: number;
  truncated: boolean;
  complete: boolean;
  cache_hit: boolean;
  /** Signed cursor for the next page; null when complete. */
  next_cursor: string | null;
  rows: TriageRow[];
  /** Quota snapshots so the client can skip auto deep-analysis when low. */
  budget: { graphql_remaining: number | null; rest_remaining: number | null };
}

export interface ScanInfo {
  cost: number;
  remaining: number | null;
  page: number;
  cacheHit: boolean;
  scan?: ScanDoc;
}

const sign = (scanId: string, cursor: string) =>
  createHmac('sha256', env.sessionSecret).update(`${scanId}.${cursor}`).digest('hex');
const b64 = (s: string) => Buffer.from(s).toString('base64url');

function makeToken(scanId: string, cursor: string | null): string | null {
  return cursor ? `${b64(cursor)}.${sign(scanId, cursor)}` : null;
}

function readToken(scanId: string, token: string): string {
  const [enc, sig] = token.split('.');
  if (!enc || !sig) throw new ApiError('INVALID_CURSOR', 'Invalid page cursor.');
  const cursor = Buffer.from(enc, 'base64url').toString();
  const expected = Buffer.from(sign(scanId, cursor));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given))
    throw new ApiError('INVALID_CURSOR', 'Invalid page cursor.');
  return cursor;
}

function respond(deps: Deps, scan: ScanDoc, cacheHit: boolean): ScanResponse {
  return {
    id: scan.id,
    owner: scan.owner,
    repo: scan.repo,
    open_total: scan.open_total,
    scanned: scan.scanned,
    truncated: scan.truncated,
    complete: scan.next_cursor === null,
    cache_hit: cacheHit,
    next_cursor: makeToken(scan.id, scan.next_cursor),
    rows: scan.rows,
    budget: {
      graphql_remaining: deps.state.graphqlRemaining ?? null,
      rest_remaining: deps.state.githubRemaining ?? null,
    },
  };
}

function checkBudget(deps: Deps, min: number): void {
  const fresh = deps.state.graphqlAt !== undefined && deps.now() - deps.state.graphqlAt < 60_000;
  if (fresh && (deps.state.graphqlRemaining ?? Number.POSITIVE_INFINITY) < min) {
    throw new ApiError(
      'SCAN_BUDGET_LOW',
      'Repository scans are paused because the shared GitHub quota is low. Try again in a while.',
      300,
    );
  }
}

async function appendPage(
  deps: Deps,
  scan: ScanDoc,
  cursor: string | null,
  info: ScanInfo,
): Promise<void> {
  const page = await deps.graphql.fetchPullPage({
    owner: scan.owner,
    repo: scan.repo,
    cursor,
    first: Math.min(PAGE, CAP - scan.scanned),
  });
  info.cost = page.rateLimit.cost;
  info.remaining = Number.isFinite(page.rateLimit.remaining) ? page.rateLimit.remaining : null;
  const ctx = { registry: {}, now: deps.now() };
  const rows = page.pulls.map((p) => triagePr(toTriageSource(scan.owner, scan.repo, p), ctx));
  scan.rows.push(...rows);
  scan.scanned = scan.rows.length;
  scan.open_total = page.openTotal;
  scan.pages++;
  scan.next_cursor = page.hasNextPage && scan.scanned < CAP ? page.endCursor : null;
  scan.truncated = scan.next_cursor === null && page.openTotal > scan.scanned;
  info.page = scan.pages;
}

export async function startScan(deps: Deps, raw: unknown, info: ScanInfo): Promise<ScanResponse> {
  const body = BodySchema.safeParse(raw);
  if (!body.success) throw new ApiError('INVALID_URL', 'Paste a GitHub repository URL.');
  const parsed = parseGithubUrl(body.data.url);
  if (!parsed.ok)
    throw new ApiError(parsed.code === 'NOT_A_PR' ? 'NOT_A_REPO' : parsed.code, parsed.message);
  if (parsed.kind !== 'repo')
    throw new ApiError(
      'NOT_A_REPO',
      'That link is a pull request; paste a repository URL to scan its open PRs.',
    );
  const key = `${parsed.owner}__${parsed.repo}`.toLowerCase();

  const recent = await deps.store.getScanKey(key).catch(() => undefined);
  if (recent && deps.now() - recent.created_at < REUSE_MS) {
    const existing = await deps.store.getScan(recent.scan_id).catch(() => undefined);
    if (existing) {
      info.cacheHit = true;
      info.page = existing.pages;
      info.scan = existing;
      return respond(deps, existing, true);
    }
  }

  checkBudget(deps, BUDGET_START_MIN);
  const scan: ScanDoc = {
    id: nanoid(10),
    owner: parsed.owner,
    repo: parsed.repo,
    created_at: new Date(deps.now()).toISOString(),
    expire_at: deps.now() + TTL_MS,
    open_total: 0,
    scanned: 0,
    truncated: false,
    pages: 0,
    next_cursor: null,
    rows: [],
  };
  await appendPage(deps, scan, null, info);
  await deps.store.putScan(scan.id, scan);
  await deps.store.putScanKey(key, { scan_id: scan.id, created_at: deps.now() }).catch(() => {});
  info.scan = scan;
  return respond(deps, scan, false);
}

const ID_RE = /^[A-Za-z0-9_-]{6,32}$/;

export async function nextPage(
  deps: Deps,
  id: string,
  token: string | undefined,
  info: ScanInfo,
): Promise<ScanResponse> {
  if (!ID_RE.test(id)) throw new ApiError('REPORT_NOT_FOUND', 'Scan not found or expired.');
  const scan = await deps.store.getScan(id);
  if (!scan) throw new ApiError('REPORT_NOT_FOUND', 'Scan not found or expired.');
  if (!token) throw new ApiError('INVALID_CURSOR', 'Missing page cursor.');
  const cursor = readToken(id, token);
  // Idempotent: a stale (already consumed) cursor returns the current state without fetching.
  if (scan.next_cursor === null || cursor !== scan.next_cursor) {
    info.cacheHit = true;
    info.page = scan.pages;
    info.scan = scan;
    return respond(deps, scan, true);
  }
  checkBudget(deps, BUDGET_PAGE_MIN);
  await appendPage(deps, scan, cursor, info);
  await deps.store.putScan(id, scan);
  info.scan = scan;
  return respond(deps, scan, false);
}

/** Read-only snapshot for the shared link (`/s/:id`); expires with the scan (7 days). */
export async function getSnapshot(deps: Deps, id: string): Promise<ScanResponse> {
  if (!ID_RE.test(id)) throw new ApiError('REPORT_NOT_FOUND', 'Snapshot not found or expired.');
  const scan = await deps.store.getScan(id);
  if (!scan) throw new ApiError('REPORT_NOT_FOUND', 'Snapshot not found or expired.');
  return { ...respond(deps, scan, true), next_cursor: null, complete: true };
}

export function scanSuccessProps(scan: ScanDoc, info: ScanInfo, durationMs: number) {
  const n = Math.max(scan.rows.length, 1);
  const hist: Record<string, number> = {};
  for (const r of scan.rows) hist[r.triageBand] = (hist[r.triageBand] ?? 0) + 1;
  return {
    owner: scan.owner,
    repo: scan.repo,
    graphql_cost: info.cost,
    remaining: info.remaining,
    pages: scan.pages,
    page: info.page,
    duration_ms: durationMs,
    open_total: scan.open_total,
    scanned: scan.scanned,
    truncated: scan.truncated,
    cache_hit: info.cacheHit,
    band_hist: hist,
    ai_share: Math.round((scan.rows.filter((r) => r.aiSignal).length / n) * 1000) / 1000,
    no_tests_share:
      Math.round((scan.rows.filter((r) => r.flags.includes('no_tests')).length / n) * 1000) / 1000,
  };
}
