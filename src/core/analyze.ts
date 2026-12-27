import { ENGINE_VERSION } from '../server/config.ts';
import { buildChecklist } from './checklist.ts';
import { detectAiSignals, isDepBot } from './checks/c10-ai.ts';
import { noiseFiles } from './checks/c12-noise.ts';
import { CHECKS } from './checks/index.ts';
import { effectiveLoc } from './checks/util.ts';
import { detectMoves } from './moves.ts';
import { rankFiles } from './rank-files.ts';
import { computeScore } from './score.ts';
import type { CheckContext, CheckId, Finding, PrInput, Report } from './types.ts';

const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low', 'info'];

/** Pure entry point: PrInput (+ pre-fetched registry results) in, Report out. */
export function analyzePr(input: PrInput, ctx: CheckContext): Report {
  const findings: Finding[] = CHECKS.flatMap((c) => c.run(input, ctx));
  findings.sort(
    (a, b) =>
      SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) ||
      a.checkId.localeCompare(b.checkId, 'en', { numeric: true }),
  );
  const { score, band, breakdown, criticalFloorApplied } = computeScore(findings);
  const ranking = rankFiles(input, findings);
  const partial = Boolean(input.partial);
  const moves = detectMoves(input);
  return {
    engineVersion: ENGINE_VERSION,
    score,
    band,
    criticalFloorApplied,
    breakdown,
    findings,
    fileRanking: ranking.files,
    top3RiskShare: ranking.top3Share,
    noiseFiles: noiseFiles(input.files.map((f) => f.path)),
    checklist: buildChecklist(findings, partial),
    aiSignals: detectAiSignals(input),
    depBot: isDepBot(input),
    partial,
    stats: {
      files: input.files.length,
      additions: input.files.reduce((n, f) => n + f.additions, 0),
      deletions: input.files.reduce((n, f) => n + f.deletions, 0),
      effectiveLoc: effectiveLoc(input),
      pureRenames: moves.pureRenames.size,
      movedLines: moves.totalMoved,
    },
    checksFired: [
      ...new Set(findings.filter((f) => f.points > 0).map((f) => f.checkId)),
    ] as CheckId[],
  };
}
