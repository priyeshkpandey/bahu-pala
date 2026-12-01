import { better } from '../../core/compare/match.ts';
import type { MatchConfidence, NormalizedComment, OurItem } from '../../core/compare/types.ts';
import { COMPARE } from '../config.ts';
import type { Prepared } from './prepare.ts';
import type { CompareOutput } from './types.ts';

const CONF: Record<'high' | 'medium' | 'low', number> = { high: 0.9, medium: 0.6, low: 0.3 };
const LEVELS: MatchConfidence[] = ['none', 'weak', 'medium', 'strong'];
const lower = (m: MatchConfidence): MatchConfidence =>
  LEVELS[Math.max(0, LEVELS.indexOf(m) - 1)] ?? 'none';

/** The most the evidence allows, from location facts alone (the model never decides these). */
export function locationCap(item: OurItem, c: NormalizedComment): MatchConfidence {
  if (!item.file || !c.path || item.file !== c.path) return 'weak'; // different file or PR-level finding
  if (
    item.line !== undefined &&
    c.line !== undefined &&
    Math.abs(item.line - c.line) <= COMPARE.lineWindow
  )
    return 'strong';
  return 'medium';
}

export interface Adjusted {
  comments: NormalizedComment[];
  matches: Map<string, Map<string, MatchConfidence>>;
  confidence: Map<string, number>;
  dropped: { unknownIds: number; nonSubstantive: number };
}

/**
 * Turns the model's schema-valid answer into comparison inputs. Code enforces: unknown ids are dropped; each comment is
 * counted once; same_issue is capped by location facts (same file + line window => strong, same file => medium, else weak);
 * related is one level lower; low confidence is one level lower. The model can never raise a match above the evidence.
 */
export function applyLlmOutput(
  output: CompareOutput,
  prep: Prepared,
  ours: OurItem[],
  comments: NormalizedComment[],
): Adjusted {
  const byKey = new Map(comments.map((c) => [c.key, c]));
  const itemByKey = new Map(ours.map((o) => [o.key, o]));
  const out: Adjusted = {
    comments: [],
    matches: new Map(),
    confidence: new Map(),
    dropped: { unknownIds: 0, nonSubstantive: 0 },
  };
  const seen = new Set<string>();
  for (const e of output.comments) {
    const key = prep.commentKeys.get(e.comment_id);
    const base = key ? byKey.get(key) : undefined;
    if (!key || !base || seen.has(key)) {
      out.dropped.unknownIds++;
      continue;
    }
    seen.add(key);
    if (!e.substantive) {
      out.dropped.nonSubstantive++;
      continue;
    }
    out.comments.push({ ...base, category: e.category, severity: e.severity });
    const m = new Map<string, MatchConfidence>();
    let topConf = 0;
    for (const x of e.matches) {
      const fk = prep.findingKeys.get(x.finding_id);
      const item = fk ? itemByKey.get(fk) : undefined;
      if (!fk || !item || x.relation === 'unrelated') {
        if (!item) out.dropped.unknownIds++;
        continue;
      }
      let level = locationCap(item, base);
      if (x.relation === 'related') level = lower(level);
      if (x.confidence === 'low') level = lower(level);
      if (level === 'none') continue;
      m.set(fk, better(m.get(fk) ?? 'none', level));
      topConf = Math.max(topConf, CONF[x.confidence]);
    }
    if (m.size > 0) out.matches.set(key, m);
    out.confidence.set(key, topConf || CONF.medium);
  }
  // comments the model never mentioned keep the heuristic classification but have no LLM matches
  for (const c of comments) if (!seen.has(c.key)) out.comments.push(c);
  return out;
}
