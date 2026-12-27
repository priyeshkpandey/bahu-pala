import { classifyFile } from '../classify-files.ts';
import { parsePatch } from '../diff-parser.ts';
import { detectMoves, discountedChange } from '../moves.ts';
import { scrub } from '../redact.ts';
import type { CheckId, Finding, PrFile, PrInput, Severity } from '../types.ts';

export function mk(
  checkId: CheckId,
  severity: Severity,
  title: string,
  rest: {
    evidence?: string;
    file?: string;
    line?: number;
    why: string;
    verify: string;
    points?: number;
  },
): Finding {
  return {
    checkId,
    severity,
    file: rest.file,
    line: rest.line,
    title,
    evidence: scrub(rest.evidence ?? ''),
    whyItMatters: rest.why,
    whatToVerify: rest.verify,
    points: rest.points ?? 0,
  };
}

/** Gives the whole point value to the first finding and 0 to the rest (so sums are not double counted). */
export function pointsOnFirst(findings: Finding[], points: number): Finding[] {
  return findings.map((f, i) => ({ ...f, points: i === 0 ? points : 0 }));
}

export function parsed(file: PrFile) {
  return parsePatch(file.patch);
}

/** Changed lines excluding generated/lock files; moved lines count at a reduced weight (see core/moves.ts). */
export function effectiveLoc(input: PrInput): number {
  const moves = detectMoves(input);
  let loc = 0;
  for (const f of input.files) {
    if (!classifyFile(f.path).isGenerated) loc += discountedChange(f, moves);
  }
  return Math.round(loc);
}

export function hasPatches(input: PrInput): boolean {
  return input.files.some((f) => f.patch !== undefined);
}
