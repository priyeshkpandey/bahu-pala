import { createHash } from 'node:crypto';
import { COMPARE } from '../../server/config.ts';
import { better, isHeadline, matchConfidence } from './match.ts';
import { COVERED } from './taxonomy.ts';
import type {
  ComparisonSummary,
  MatchConfidence,
  NormalizedComment,
  OurItem,
  Presence,
  Quadrant,
  ReviewerClass,
  ReviewItem,
} from './types.ts';

const SEV_RANK = { info: 0, low: 1, medium: 2, high: 3, critical: 4 } as const;
const CLASSES: ReviewerClass[] = ['human', 'ai'];

export interface PrContext {
  reportId: string;
  owner: string;
  repo: string;
  prNumber: number;
  headSha: string;
  commentCount: number;
  prAiAuthored: boolean;
  ecosystem: string;
  sizeBand: string;
  engineVersion: string;
  snapshotTs: string;
  /** 'heuristic' (default) or 'llm'; LLM rows are stamped with provider/model/prompt version. */
  method?: 'heuristic' | 'llm';
  llm?: { provider: string; model: string; promptVersion: string };
}

const id = (...parts: Array<string | number>) =>
  createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 20);

/** Our findings that enter the comparison: severity >= config minimum, excluding informational C10/C12. */
export function ourItems(
  findings: Array<{
    checkId: string;
    severity: keyof typeof SEV_RANK;
    file?: string;
    line?: number;
  }>,
): OurItem[] {
  const min = SEV_RANK[COMPARE.minSeverity];
  const seen = new Set<string>();
  const out: OurItem[] = [];
  for (const f of findings) {
    if (f.checkId === 'C10' || f.checkId === 'C12' || SEV_RANK[f.severity] < min) continue;
    const key = `${f.checkId}:${f.file ?? ''}:${f.line ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      checkId: f.checkId as OurItem['checkId'],
      severity: f.severity,
      file: f.file,
      line: f.line,
      key,
    });
  }
  return out;
}

/**
 * Per reviewer class, buckets our findings and the reviewer's comments:
 *  - "Missed by reviewer" (ours_only) counts ONLY when that class actually reviewed the PR.
 *  - Outdated comments are separated and never become "caught by reviewer, missed by us".
 *  - weak matches are reported as their own bucket and stay out of headline numbers.
 */
export function compare(
  ctx: PrContext,
  ours: OurItem[],
  comments: NormalizedComment[],
  presence: Presence,
  /** LLM-derived matches (already capped by code): commentKey -> findingKey -> confidence. Replaces keyword matching. */
  override?: {
    matches: Map<string, Map<string, MatchConfidence>>;
    confidence: Map<string, number>;
  },
): { items: ReviewItem[]; summary: ComparisonSummary } {
  const items: ReviewItem[] = [];
  const base = {
    report_id: ctx.reportId,
    snapshot_ts: ctx.snapshotTs,
    comment_count: ctx.commentCount,
    owner: ctx.owner,
    repo: ctx.repo,
    pr_number: ctx.prNumber,
    head_sha: ctx.headSha,
    pr_ai_authored: ctx.prAiAuthored,
    ecosystem: ctx.ecosystem,
    pr_size_band: ctx.sizeBand,
    engine_version: ctx.engineVersion,
    compare_version: COMPARE.version,
    method: ctx.method ?? ('heuristic' as const),
    llm_provider: ctx.llm?.provider ?? null,
    llm_model: ctx.llm?.model ?? null,
    prompt_version: ctx.llm?.promptVersion ?? null,
  };
  const counts: ComparisonSummary['quadrant_counts'] = { human: {}, ai: {} };
  const mix: ComparisonSummary['match_mix'] = {
    human: { strong: 0, medium: 0, weak: 0 },
    ai: { strong: 0, medium: 0, weak: 0 },
  };
  const bump = (cls: ReviewerClass, q: Quadrant) => {
    counts[cls][q] = (counts[cls][q] ?? 0) + 1;
  };

  for (const cls of CLASSES) {
    const present = cls === 'human' ? presence.human : presence.ai;
    const theirs = comments.filter((c) => c.reviewerClass === cls);
    const commentBest = new Map<string, MatchConfidence>();

    for (const o of ours) {
      let best: MatchConfidence = 'none';
      for (const c of theirs) {
        const m = override
          ? (override.matches.get(c.key)?.get(o.key) ?? 'none')
          : matchConfidence(o, c);
        best = better(best, m);
        if (m !== 'none') commentBest.set(c.key, better(commentBest.get(c.key) ?? 'none', m));
      }
      const quadrant: Quadrant | null = !present
        ? null
        : isHeadline(best)
          ? 'both'
          : best === 'weak'
            ? 'weak_match'
            : 'ours_only';
      if (quadrant) {
        bump(cls, quadrant);
        if (best !== 'none' && best !== undefined) mix[cls][best as 'strong' | 'medium' | 'weak']++;
      }
      items.push({
        ...base,
        side: 'ours',
        reviewer_class: cls,
        reviewer_name: null,
        author_assoc: null,
        reviewer_present: present,
        check_id: o.checkId,
        category: null,
        covered: true,
        severity: o.severity,
        path: o.file ?? null,
        line: o.line ?? null,
        outdated: false,
        matched: isHeadline(best),
        match_confidence: best,
        quadrant,
        comment_url: null,
        body_len: null,
        body_hash: null,
        llm_confidence: null,
        item_id: id(ctx.reportId, ctx.snapshotTs, ctx.method ?? 'heuristic', 'ours', cls, o.key),
      });
    }

    for (const c of theirs) {
      const m = commentBest.get(c.key) ?? 'none';
      const covered = COVERED.has(c.category);
      const quadrant: Quadrant = isHeadline(m)
        ? 'both'
        : m === 'weak'
          ? 'weak_match'
          : c.outdated
            ? 'outdated'
            : covered
              ? 'reviewer_only_in_scope'
              : 'reviewer_only_out_scope';
      // Pairs are counted once, from our side; reviewer-side rows only add their own one-sided buckets.
      if (quadrant !== 'both' && quadrant !== 'weak_match') bump(cls, quadrant);
      items.push({
        ...base,
        side: 'reviewer',
        reviewer_class: cls,
        reviewer_name: cls === 'ai' ? (c.product ?? null) : null,
        author_assoc: c.authorAssoc || null,
        reviewer_present: true,
        check_id: null,
        category: c.category,
        covered,
        severity: c.severity,
        path: c.path ?? null,
        line: c.line ?? null,
        outdated: c.outdated,
        matched: isHeadline(m),
        match_confidence: m,
        quadrant,
        comment_url: c.url || null,
        body_len: c.bodyLen,
        body_hash: c.bodyHash,
        llm_confidence: override?.confidence.get(c.key) ?? null,
        item_id: id(
          ctx.reportId,
          ctx.snapshotTs,
          ctx.method ?? 'heuristic',
          'reviewer',
          cls,
          c.key,
        ),
      });
    }
  }

  // Unknown bots are listed (bot logins are not people) so the admin can classify them; they enter no headline.
  for (const login of presence.unknownBots) {
    items.push({
      ...base,
      side: 'reviewer',
      reviewer_class: 'unknown',
      reviewer_name: login,
      author_assoc: null,
      reviewer_present: false,
      check_id: null,
      category: null,
      covered: false,
      severity: 'low',
      path: null,
      line: null,
      outdated: false,
      matched: false,
      match_confidence: 'none',
      quadrant: null,
      comment_url: null,
      body_len: null,
      body_hash: null,
      llm_confidence: null,
      item_id: id(ctx.reportId, ctx.snapshotTs, ctx.method ?? 'heuristic', 'unknown', login),
    });
  }

  const summary: ComparisonSummary = {
    snapshot_ts: ctx.snapshotTs,
    comment_count: ctx.commentCount,
    reviewed_by: { human: presence.human, ai: presence.ai },
    ai_reviewers: presence.aiProducts,
    quadrant_counts: counts,
    match_mix: mix,
    outdated_count: items.filter(
      (i) => i.side === 'reviewer' && i.outdated && i.reviewer_class !== 'unknown',
    ).length,
    unknown_bots: presence.unknownBots.length,
  };
  return { items, summary };
}
