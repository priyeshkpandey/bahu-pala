import { COMPARE } from '../../server/config.ts';
import { CHECK_CATEGORIES } from './taxonomy.ts';
import type { MatchConfidence, NormalizedComment, OurItem } from './types.ts';

const compatible = (item: OurItem, c: NormalizedComment) =>
  (CHECK_CATEGORIES[item.checkId] ?? []).includes(c.category);

/**
 * strong: same file, lines within the window, compatible category.
 * medium: same file, compatible category.
 * weak:   a PR-level finding (no file) and a same-category comment anywhere on the PR.
 * Location facts are decided here in code, never by a model.
 */
export function matchConfidence(item: OurItem, c: NormalizedComment): MatchConfidence {
  if (!compatible(item, c)) return 'none';
  if (item.file && c.path) {
    if (item.file !== c.path) return 'none';
    if (
      item.line !== undefined &&
      c.line !== undefined &&
      Math.abs(item.line - c.line) <= COMPARE.lineWindow
    )
      return 'strong';
    return 'medium';
  }
  if (!item.file) return 'weak';
  return 'none';
}

const RANK: Record<MatchConfidence, number> = { none: 0, weak: 1, medium: 2, strong: 3 };
export const better = (a: MatchConfidence, b: MatchConfidence): MatchConfidence =>
  RANK[a] >= RANK[b] ? a : b;
export const isHeadline = (m: MatchConfidence): boolean => m === 'strong' || m === 'medium';
