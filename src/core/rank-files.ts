import { FILE_RISK_SEVERITY_PTS, THRESHOLDS as T } from '../server/config.ts';
import { classifyFile } from './classify-files.ts';
import { detectMoves, discountedChange, isPureRename } from './moves.ts';
import type { Finding, PrInput, RankedFile } from './types.ts';

export interface Ranking {
  files: RankedFile[];
  /** Share of total risk in the top 3 files; null when fewer than 6 files were ranked. */
  top3Share: number | null;
}

export function rankFiles(input: PrInput, findings: Finding[]): Ranking {
  const noTests = !input.files.some((f) => classifyFile(f.path).isTest);
  const moves = detectMoves(input);
  const ranked: RankedFile[] = [];
  for (const f of input.files) {
    const cls = classifyFile(f.path);
    if (cls.isGenerated) continue;
    const reasons: string[] = [];
    if (isPureRename(f)) {
      // Only the path changed: nothing to read. Still listed (low) so the reviewer sees what moved.
      ranked.push({
        path: f.path,
        risk: T.pureRenameRisk,
        reasons: ['renamed, no content change'],
        additions: 0,
        deletions: 0,
      });
      continue;
    }
    const changed = discountedChange(f, moves);
    let risk = Math.min(10, changed / 50);
    if (risk >= 2) reasons.push(`${f.additions + f.deletions} changed lines`);
    const moved = (moves.movedAdds.get(f.path) ?? 0) + (moves.movedDels.get(f.path) ?? 0);
    if (moved >= 10 && moved * 2 >= f.additions + f.deletions)
      reasons.push(`${moved} moved lines (discounted)`);
    for (const c of cls.sensitive) {
      risk += 3;
      reasons.push(`sensitive: ${c}`);
    }
    if (cls.isSource && noTests) {
      risk += 2;
      reasons.push('source changed, no tests in PR');
    }
    if (cls.isManifest) {
      risk += 2;
      reasons.push('dependency manifest');
    }
    for (const fi of findings.filter((x) => x.file === f.path)) {
      const p = FILE_RISK_SEVERITY_PTS[fi.severity];
      if (p > 0) {
        risk += p;
        reasons.push(fi.title);
      }
    }
    if (cls.isTest && !cls.isSource && reasons.length === 0) risk *= 0.5;
    ranked.push({
      path: f.path,
      risk: Math.round(risk * 10) / 10,
      reasons: [...new Set(reasons)].slice(0, 4),
      additions: f.additions,
      deletions: f.deletions,
    });
  }
  ranked.sort((a, b) => b.risk - a.risk || a.path.localeCompare(b.path));
  const total = ranked.reduce((n, r) => n + r.risk, 0);
  const top3 = ranked.slice(0, 3).reduce((n, r) => n + r.risk, 0);
  return {
    files: ranked.slice(0, Math.max(T.rankTop, 0)),
    top3Share:
      ranked.length >= T.top3ShareMinFiles && total > 0
        ? Math.round((top3 / total) * 1000) / 1000
        : null,
  };
}
