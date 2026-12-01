import { compare, normalizeComments, ourItems } from '../../core/compare/index.ts';
import type { ComparisonSummary } from '../../core/compare/types.ts';
import type { PrMeta, Report } from '../../core/types.ts';
import { applyLlmOutput } from '../compare-llm/postprocess.ts';
import { prepareInput } from '../compare-llm/prepare.ts';
import { PROMPT_VERSION } from '../compare-llm/prompt.ts';
import { loadLlmConfig } from '../compare-llm/router.ts';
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
  // `texts` (cleaned comment text) exists in memory only, for the optional LLM pass; it is never persisted.
  const { comments, presence, texts } = normalizeComments(bundle, {
    prAuthor: meta.authorLogin,
    headSha: meta.headSha,
    overrides,
    withText: true,
  });
  const report: Report = stored.report;
  const ctxBase = {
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
  };
  const ours = ourItems(report.findings);

  // 1) Heuristic comparison: always computed and persisted first (the LLM pass is an optional upgrade on top).
  const { items, summary } = compare(ctxBase, ours, comments, presence);
  if (items.length > 0) deps.sink.write(items as unknown as EventRow[], 'review_items');
  await deps.store.mergeReport(stored.id, { comparison: summary });

  // 2) Optional LLM pass (admin-only analytics; disabled by default; failures fall back silently to the heuristic).
  let llmInfo: Record<string, unknown> = { llm: 'off' };
  if (deps.llm) {
    try {
      const cfg = await loadLlmConfig(deps.store);
      const prep = cfg.enabled ? prepareInput(ours, report.findings, comments, texts) : null;
      if (prep) {
        const run = await deps.llm.run(prep.input, cfg, { reportId: stored.id });
        if (run.result) {
          const adj = applyLlmOutput(run.result.output, prep, ours, comments);
          const llmCmp = compare(
            {
              ...ctxBase,
              method: 'llm',
              llm: {
                provider: run.result.provider,
                model: run.result.model,
                promptVersion: PROMPT_VERSION,
              },
            },
            ours,
            adj.comments,
            presence,
            { matches: adj.matches, confidence: adj.confidence },
          );
          if (llmCmp.items.length > 0)
            deps.sink.write(llmCmp.items as unknown as EventRow[], 'review_items');
          await deps.store.mergeReport(stored.id, {
            comparison_llm: {
              ...llmCmp.summary,
              provider: run.result.provider,
              model: run.result.model,
              prompt_version: PROMPT_VERSION,
            },
          });
          llmInfo = {
            llm: 'ok',
            provider: run.result.provider,
            model: run.result.model,
            cache_hit: run.cacheHit,
            overflow: prep.overflow,
            dropped_unknown_ids: adj.dropped.unknownIds,
          };
        } else {
          llmInfo = { llm: 'fallback_heuristic', outcomes: run.outcomes.map((o) => o.outcome) };
        }
      }
    } catch {
      llmInfo = { llm: 'error' };
    }
  }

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
      ...llmInfo,
    },
    { report_id: stored.id },
  );
  return { ran: true, calls };
}
