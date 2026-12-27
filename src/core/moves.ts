import { THRESHOLDS as T } from '../server/config.ts';
import { classifyFile } from './classify-files.ts';
import { parsePatch } from './diff-parser.ts';
import type { PrFile, PrInput } from './types.ts';

/** A rename/copy with no content change (GitHub reports 0 additions and 0 deletions for it). */
export const isPureRename = (f: PrFile): boolean =>
  (f.status === 'renamed' || f.status === 'copied') && f.additions === 0 && f.deletions === 0;

export interface MoveInfo {
  /** Files that were only renamed/copied. */
  pureRenames: Set<string>;
  /** Added / removed lines per file whose text also appears as a removed / added line elsewhere in the PR. */
  movedAdds: Map<string, number>;
  movedDels: Map<string, number>;
  /** Exact line numbers (old file for removed, new file for added) that were matched as moved, per file. */
  movedRemovedLines: Map<string, Set<number>>;
  movedAddedLines: Map<string, Set<number>>;
  /** Total moved lines (each move counted once, on the added side). */
  totalMoved: number;
}

const MAX_LINES = 200_000; // bound the work on huge PRs
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

const addTo = (m: Map<string, Set<number>>, path: string, line: number) => {
  const set = m.get(path);
  if (set) set.add(line);
  else m.set(path, new Set([line]));
};

const cache = new WeakMap<PrInput, MoveInfo>();

/**
 * Detects moved code: an added line whose normalized text (whitespace collapsed) equals a removed line anywhere in the
 * PR (another file, or the same file reordered/reindented) is a "move". Very short lines (braces, `end`) never count.
 * Moves only DISCOUNT size-based risk (C1, per-file ranking); the security checks (C5, C8) still scan every added line.
 */
export function detectMoves(input: PrInput): MoveInfo {
  const hit = cache.get(input);
  if (hit) return hit;
  const info: MoveInfo = {
    pureRenames: new Set(),
    movedAdds: new Map(),
    movedDels: new Map(),
    movedRemovedLines: new Map(),
    movedAddedLines: new Map(),
    totalMoved: 0,
  };
  const removed = new Map<string, { path: string; line: number }[]>(); // normalized text -> removals (stack)
  const parsedFiles: { path: string; added: { n: string; line: number }[] }[] = [];
  let seen = 0;
  for (const f of input.files) {
    if (isPureRename(f)) info.pureRenames.add(f.path);
    if (!f.patch || classifyFile(f.path).isGenerated) continue;
    const p = parsePatch(f.patch);
    seen += p.added.length + p.removed.length;
    if (seen > MAX_LINES) break;
    for (const r of p.removed) {
      const n = norm(r.text);
      if (n.length < T.moveMinChars) continue;
      const entry = { path: f.path, line: r.line };
      const stack = removed.get(n);
      if (stack) stack.push(entry);
      else removed.set(n, [entry]);
    }
    parsedFiles.push({
      path: f.path,
      added: p.added.map((a) => ({ n: norm(a.text), line: a.line })),
    });
  }
  for (const pf of parsedFiles) {
    for (const { n, line } of pf.added) {
      if (n.length < T.moveMinChars) continue;
      const from = removed.get(n)?.pop();
      if (from === undefined) continue;
      info.movedAdds.set(pf.path, (info.movedAdds.get(pf.path) ?? 0) + 1);
      info.movedDels.set(from.path, (info.movedDels.get(from.path) ?? 0) + 1);
      addTo(info.movedAddedLines, pf.path, line);
      addTo(info.movedRemovedLines, from.path, from.line);
      info.totalMoved++;
    }
  }
  cache.set(input, info);
  return info;
}

/** Changed lines of a file with moved lines weighted down (a move is not new logic). */
export function discountedChange(f: PrFile, m: MoveInfo): number {
  const moved = (m.movedAdds.get(f.path) ?? 0) + (m.movedDels.get(f.path) ?? 0);
  return f.additions + f.deletions - moved * (1 - T.movedLineWeight);
}
