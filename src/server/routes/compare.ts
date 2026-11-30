import { compare, normalizeComments, ourItems } from '../../core/compare/index.ts';
import type { ComparisonSummary } from '../../core/compare/types.ts';
import type { PrMeta, Report } from '../../core/types.ts';
import { ENGINE_VERSION } from '../config.ts';
import type { Deps } from '../deps.ts';
import type { EventRow } from '../metrics/schema.ts';
import type { StoredReport } from './analyze.ts';

/** Derived-only summary stored on the report (no comment text, no logins). */
export type { ComparisonSummary };

/**
 * Reviewer comparison (admin analytics), run AFTER the analysis response was sent. Extra GitHub calls happen only
 * when the PR has comments, and are skipped when the stored comparison already covers the same comment count.
 * Comment bodies live in memory inside normalizeComments() only; rows/summary/events carry derived fields.
 */
export async function maybeCompare(
  deps: Deps,
  stored: StoredReport,
  meta: PrMeta,
  commentCount: number,
): Promise<{ ran: boolean; calls: number }> {
  if (commentCount <= 0) return { ran: false, calls: 0 };
  if (stored.comparison?.comment_count === commentCount) return { ran: false, calls: 0 };
  if (!deps.metrics.enabled()) return { ran: false, calls: 0 };
  const t0 = performance.now();
  const ref = { owner: meta.owner, repo: meta.repo, number: meta.number };
  const { bundle, calls } = await deps.github.getComments(ref);
  const overrides = await deps.store.getBotOverrides().catch(() => ({}));
  const { comments, presence } = normalizeComments(bundle, {
    prAuthor: meta.authorLogin,
    headSha: meta.headSha,
    overrides,
  });
  const report: Report = stored.report;
  const { items, summary } = compare(
    {
      reportId: stored.id,
      owner: meta.owner,
      repo: meta.repo,
      prNumber: meta.number,
      headSha: meta.headSha,
      commentCount,
      prAiAuthored: stored.ai_authored ?? report.aiSignals.length > 0,
      ecosystem: stored.language ?? 'unknown',
      sizeBand: stored.size_band ?? 'unknown',
      engineVersion: ENGINE_VERSION,
      snapshotTs: new Date(deps.now()).toISOString(),
    },
    ourItems(report.findings),
    comments,
    presence,
  );
  if (items.length > 0) deps.sink.write(items as unknown as EventRow[], 'review_items');
  await deps.store.mergeReport(stored.id, { comparison: summary });
  deps.metrics.emit(
    'review_compare_computed',
    {
      reviewed_by_human: summary.reviewed_by.human,
      reviewed_by_ai: summary.reviewed_by.ai,
      ai_reviewers: summary.ai_reviewers,
      quadrant_counts: summary.quadrant_counts,
      match_mix: summary.match_mix,
      outdated_count: summary.outdated_count,
      duration_ms: Math.round(performance.now() - t0),
      extra_github_calls: calls,
      comment_count: commentCount,
    },
    { report_id: stored.id },
  );
  return { ran: true, calls };
}
