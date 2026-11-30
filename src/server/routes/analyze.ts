import { nanoid } from 'nanoid';
import { z } from 'zod';
import { analyzePr } from '../../core/analyze.ts';
import type { ComparisonSummary } from '../../core/compare/types.ts';
import { extractDependencies } from '../../core/extract-deps.ts';
import { parseGithubUrl } from '../../core/parse-url.ts';
import type { PrInput, Report } from '../../core/types.ts';
import { ENGINE_VERSION } from '../config.ts';
import type { Deps } from '../deps.ts';
import { ApiError } from '../errors.ts';
import type { Collector } from '../metrics/collector.ts';
import { primaryLanguage } from '../metrics/collector.ts';

const sizeBand = (loc: number) =>
  loc <= 50 ? '0-50' : loc <= 200 ? '51-200' : loc <= 1000 ? '201-1000' : '1000+';

const BodySchema = z.object({ url: z.string().max(300) });

export interface StoredReport {
  id: string;
  owner: string;
  repo: string;
  pr_number: number;
  title: string;
  head_sha: string;
  engine_version: string;
  created_at: string;
  score: number;
  band: string;
  report: Report;
  /** Derived-only reviewer comparison snapshot (admin analytics); see routes/compare.ts. */
  comparison?: ComparisonSummary;
  /** Coarse, non-identifying slicing dimensions for admin analytics. */
  language?: string;
  size_band?: string;
  ai_authored?: boolean;
}

/** Side channel from analyzeUrl to the route: what the after-response comparison job needs. */
export interface AnalyzeTrace {
  meta?: import('../../core/types.ts').PrMeta;
  commentCount?: number;
  stored?: StoredReport;
}

export interface AnalyzeResponse {
  id: string;
  cached: boolean;
  stale?: boolean;
  pr: { owner: string; repo: string; number: number; title: string; head_sha: string; url: string };
  report: Report;
}

const prUrl = (s: Pick<StoredReport, 'owner' | 'repo' | 'pr_number'>) =>
  `https://github.com/${s.owner}/${s.repo}/pull/${s.pr_number}`;

function toResponse(s: StoredReport, cached: boolean, stale = false): AnalyzeResponse {
  return {
    id: s.id,
    cached,
    ...(stale ? { stale: true } : {}),
    pr: {
      owner: s.owner,
      repo: s.repo,
      number: s.pr_number,
      title: s.title,
      head_sha: s.head_sha,
      url: prUrl(s),
    },
    report: s.report,
  };
}

export async function analyzeUrl(
  deps: Deps,
  rawUrl: unknown,
  obs?: Collector,
  trace?: AnalyzeTrace,
): Promise<AnalyzeResponse> {
  const timed = async <T>(stage: string, fn: () => Promise<T> | T): Promise<T> => {
    const t0 = performance.now();
    try {
      return await fn();
    } finally {
      obs?.stage(stage, performance.now() - t0);
    }
  };
  const body = BodySchema.safeParse(rawUrl);
  if (!body.success) throw new ApiError('INVALID_URL', 'Paste a GitHub pull request URL.');
  const parsed = parseGithubUrl(body.data.url);
  if (!parsed.ok)
    throw new ApiError(parsed.code === 'NOT_A_REPO' ? 'NOT_A_PR' : parsed.code, parsed.message);
  if (parsed.kind === 'repo')
    throw new ApiError('NOT_A_PR', 'That link is a repository, not a pull request.');
  const ref = { owner: parsed.owner, repo: parsed.repo, number: parsed.number };
  const latestKey = `latest__${ref.owner}__${ref.repo}__${ref.number}`.toLowerCase();

  let pull: Awaited<ReturnType<Deps['github']['getPull']>>;
  try {
    pull = await timed('github_pull_ms', () => deps.github.getPull(ref));
  } catch (e) {
    // Rate limited upstream: serve the last stored report for this PR if there is one.
    if (e instanceof ApiError && e.code === 'GITHUB_RATE_LIMITED') {
      const id = await deps.store.getReportId(latestKey).catch(() => undefined);
      const stored = id
        ? ((await deps.store.getReport(id).catch(() => undefined)) as StoredReport | undefined)
        : undefined;
      if (stored) return toResponse(stored, true, true);
    }
    throw e;
  }

  if (trace) {
    trace.meta = pull.meta;
    trace.commentCount = pull.commentCount;
  }
  const key =
    `${ref.owner}__${ref.repo}__${ref.number}__${pull.meta.headSha}__${ENGINE_VERSION}`.toLowerCase();
  const existingId = await deps.store.getReportId(key).catch(() => undefined);
  if (existingId) {
    const stored = (await deps.store.getReport(existingId).catch(() => undefined)) as
      | StoredReport
      | undefined;
    if (stored) {
      if (trace) trace.stored = stored;
      return toResponse(stored, true);
    }
  }

  const [{ files, partial }, commits] = await timed('github_files_ms', () =>
    Promise.all([deps.github.getFiles(ref, pull.changedFiles), deps.github.getCommits(ref)]),
  );
  const input: PrInput = { meta: pull.meta, body: pull.body, files, commits, partial };
  const registry = await timed('registry_ms', () =>
    deps.registry.lookup(extractDependencies(input)),
  );
  const report = await timed('scan_ms', () => analyzePr(input, { registry, now: deps.now() }));

  const stored: StoredReport = {
    id: nanoid(10),
    owner: ref.owner,
    repo: ref.repo,
    pr_number: ref.number,
    title: pull.meta.title.slice(0, 200),
    head_sha: pull.meta.headSha,
    engine_version: ENGINE_VERSION,
    created_at: new Date(deps.now()).toISOString(),
    score: report.score,
    band: report.band,
    report,
    language: primaryLanguage(report.fileRanking.map((f) => f.path)),
    size_band: sizeBand(report.stats.effectiveLoc),
    ai_authored: report.aiSignals.length > 0,
  };
  if (trace) trace.stored = stored;
  await timed('persist_ms', async () => {
    await deps.store.putReport(stored.id, stored);
    await Promise.all([
      deps.store.putReportKey(key, stored.id),
      deps.store.putReportKey(latestKey, stored.id),
    ]).catch(() => {});
  });
  return toResponse(stored, false);
}

export async function loadReport(deps: Deps, id: string): Promise<AnalyzeResponse> {
  if (!/^[A-Za-z0-9_-]{6,32}$/.test(id))
    throw new ApiError('REPORT_NOT_FOUND', 'Report not found.');
  const stored = (await deps.store.getReport(id)) as StoredReport | undefined;
  if (!stored) throw new ApiError('REPORT_NOT_FOUND', 'Report not found.');
  return toResponse(stored, true);
}
