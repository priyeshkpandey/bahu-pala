import { detectAiSignals, isDepBot } from './checks/c10-ai.ts';
import { CHECKS } from './checks/index.ts';
import { classifyFile } from './classify-files.ts';
import { computeScore } from './score.ts';
import type { CheckContext, Finding, PrInput, TriageFlag, TriageRow } from './types.ts';

/** Metadata as returned by the repo scan (no diff patches). */
export interface TriageSource {
  input: PrInput;
  createdAt: string;
  updatedAt: string;
  ciState: TriageRow['ciState'];
  reviewState: TriageRow['reviewState'];
  reviewCount: number;
  /** Total files in the PR (the file list itself is capped). */
  filesTotal: number;
  additions: number;
  deletions: number;
  /** True when more files exist than were listed (size is a lower bound). */
  filesTruncated: boolean;
}

const SEV = ['critical', 'high', 'medium', 'low', 'info'];
const DAY = 86_400_000;

/**
 * Metadata-only scoring. Runs ONLY checks tagged `requires: 'meta'`; patch-dependent checks (C3, C4-resolve,
 * C5, C7-content, C8) are skipped, not zeroed. Same weights/bands as the deep analysis (single source: config.ts).
 */
export function triagePr(src: TriageSource, ctx: CheckContext): TriageRow {
  const { input } = src;
  const findings: Finding[] = CHECKS.filter((c) => c.requires === 'meta').flatMap((c) =>
    c.run(input, ctx),
  );
  const { score, band } = computeScore(findings);
  const classes = input.files.map((f) => classifyFile(f.path));
  const depBot = isDepBot(input);

  const flags: TriageFlag[] = [];
  if (findings.some((f) => f.checkId === 'C2' && f.severity === 'medium')) flags.push('no_tests');
  if (classes.some((c) => c.sensitive.length > 0)) flags.push('sensitive_path');
  if (classes.some((c) => c.isManifest)) flags.push('deps_changed');
  if (classes.some((c) => c.isCiConfig)) flags.push('ci_changed');
  if (
    findings.some((f) => f.checkId === 'C9' && f.points > 0 && /without a lockfile/.test(f.title))
  )
    flags.push('no_lockfile');
  if (src.ciState === 'failure') flags.push('ci_failing');
  if (input.meta.draft) flags.push('draft');
  if (src.filesTruncated) flags.push('many_files');

  const reasons = findings
    .filter((f) => f.severity !== 'info' || f.checkId === 'C10')
    .sort((a, b) => SEV.indexOf(a.severity) - SEV.indexOf(b.severity) || b.points - a.points)
    .slice(0, 3)
    .map((f) => f.title);

  const daysWaiting = Math.max(0, (ctx.now - Date.parse(src.createdAt)) / DAY);
  const waitBonus =
    src.reviewCount === 0 && !input.meta.draft ? Math.min(daysWaiting, 30) * 0.5 : 0;

  return {
    number: input.meta.number,
    title: input.meta.title.slice(0, 120),
    author: { login: input.meta.authorLogin, type: input.meta.authorType },
    isDraft: Boolean(input.meta.draft),
    createdAt: src.createdAt,
    updatedAt: src.updatedAt,
    filesTotal: src.filesTotal,
    additions: src.additions,
    deletions: src.deletions,
    headSha: input.meta.headSha,
    triageScore: score,
    triageBand: band,
    flags,
    reasons,
    ciState: src.ciState,
    reviewState: src.reviewState,
    aiSignal: detectAiSignals(input).length > 0,
    depBot,
    priority: Math.round((score + waitBonus) * 10) / 10,
    confidence: 'metadata',
  };
}
