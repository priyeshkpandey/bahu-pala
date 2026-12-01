import { createHash } from 'node:crypto';
import type { NormalizedComment, OurItem } from '../../core/compare/types.ts';
import { scrub } from '../../core/redact.ts';
import { LLM } from '../config.ts';
import type { CompareInput } from './types.ts';

const EMAIL = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g;

/** Redacts secrets (known token patterns) and emails, collapses whitespace, caps length. Applied BEFORE anything leaves the process. */
export function redactForLlm(text: string, max: number = LLM.maxCommentChars): string {
  return scrub(text.replace(EMAIL, '[email]').replace(/\s+/g, ' ').trim(), max);
}

export interface Prepared {
  input: CompareInput;
  /** id maps back to the real keys (code-side only; the model sees F1/C1). */
  findingKeys: Map<string, string>;
  commentKeys: Map<string, string>;
  /** Comments beyond the cap are left to the heuristic. */
  overflow: number;
}

export function prepareInput(
  ours: OurItem[],
  findings: Array<{
    checkId: string;
    title: string;
    evidence: string;
    severity: string;
    file?: string;
    line?: number;
  }>,
  comments: NormalizedComment[],
  texts: Map<string, string>,
): Prepared | null {
  const cand = comments.filter((c) => (texts.get(c.key) ?? '').trim().length > 0);
  if (cand.length === 0) return null; // nothing to ask: skip the call
  const used = cand.slice(0, LLM.maxComments);
  const findingKeys = new Map<string, string>();
  const commentKeys = new Map<string, string>();
  const outF: CompareInput['findings'] = [];
  for (const o of ours.slice(0, LLM.maxFindings)) {
    const f = findings.find(
      (x) => x.checkId === o.checkId && x.file === o.file && x.line === o.line,
    );
    const id = `F${outF.length + 1}`;
    findingKeys.set(id, o.key);
    outF.push({
      finding_id: id,
      check_id: o.checkId,
      title: redactForLlm(f?.title ?? o.checkId, 160),
      path: o.file,
      line: o.line,
      severity: o.severity,
      evidence: redactForLlm(f?.evidence ?? '', LLM.maxEvidenceChars),
    });
  }
  const outC: CompareInput['comments'] = used.map((c, i) => {
    const id = `C${i + 1}`;
    commentKeys.set(id, c.key);
    return {
      comment_id: id,
      reviewer_class: c.reviewerClass,
      path: c.path,
      line: c.line,
      outdated: c.outdated,
      body: redactForLlm(texts.get(c.key) ?? ''),
    };
  });
  return {
    input: { findings: outF, comments: outC },
    findingKeys,
    commentKeys,
    overflow: cand.length - used.length,
  };
}

/** Cache key over the normalized input (hash only; the input text is never stored). */
export function cacheKey(promptVersion: string, model: string, input: CompareInput): string {
  return createHash('sha256')
    .update(`${promptVersion}|${model}|${JSON.stringify(input)}`)
    .digest('hex');
}
