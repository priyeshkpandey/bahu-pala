import { createHash } from 'node:crypto';
import { COMPARE } from '../../server/config.ts';
import type { Adapted } from './adapters.ts';
import { adaptAiComment } from './adapters.ts';
import { classifyLogin, productId } from './bots.ts';
import { categorize } from './taxonomy.ts';
import type {
  BotOverride,
  CommentBundle,
  CommentSeverity,
  NormalizedComment,
  Presence,
} from './types.ts';

const CONCERN =
  /\b(bug|issue|problem|should|shouldn'?t|must|needs?|missing|wrong|incorrect|fail\w*|break\w*|instead|consider|why|risk|unsafe|insecure|leak\w*|race|error|security|test|regress\w*|concern|avoid|don'?t|doesn'?t|won'?t|can'?t|unused|redundant|duplicate)\b/i;
const TRIVIAL =
  /^(lgtm|looks good( to me)?|thanks?( you)?|thank you|ty|\+1|👍|approved?|ship it|nice|great|done|fixed|ok(ay)?)\b[\s!.:)]*$/i;
const COMMAND = /^\s*@[\w-]+(\[bot\])?\s+[\w\s-]{0,40}$/;
const NIT = /^\s*(nit|optional|minor|style)\b/i;
const BUGGY =
  /\b(security|vulnerab\w*|crash\w*|data loss|race condition|breaks?|regression|leak\w*)\b/i;

const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);

function humanSeverity(text: string): CommentSeverity {
  if (NIT.test(text)) return 'low';
  if (BUGGY.test(text)) return 'high';
  return 'medium';
}

/** True when a human comment reads as a concern about the change (not thanks, a bare question, or a bot command). */
function humanSubstantive(text: string): boolean {
  const t = text.trim();
  if (t.length < COMPARE.minHumanBodyChars) return false;
  if (TRIVIAL.test(t) || COMMAND.test(t)) return false;
  if (t.endsWith('?') && !CONCERN.test(t) && t.length < 120) return false;
  return CONCERN.test(t) || t.length >= 120;
}

function stripQuotes(body: string): string {
  return body
    .replace(/^>.*$/gm, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface NormalizeOptions {
  /** Also return the cleaned comment texts (IN MEMORY ONLY, for the comparison LLM). Never persist or log them. */
  withText?: boolean;
  prAuthor: string;
  headSha: string;
  overrides?: Record<string, BotOverride>;
}

/**
 * Turns raw comments into derived-only records. Bodies are read here (in memory) for classification and then
 * discarded: the output contains only class, AI product name, association, path/line, category, severity,
 * a public comment URL, body length and a hash. Human logins are never copied into the output.
 */
export function normalizeComments(
  bundle: CommentBundle,
  o: NormalizeOptions,
): { comments: NormalizedComment[]; presence: Presence; texts: Map<string, string> } {
  const author = o.prAuthor.toLowerCase();
  const presence: Presence = { human: false, ai: false, aiProducts: [], unknownBots: [] };
  const comments: NormalizedComment[] = [];
  const texts = new Map<string, string>();
  const products = new Set<string>();
  const unknown = new Set<string>();
  const who = (login: string, type: string) => classifyLogin(login, type, o.overrides);

  const note = (c: ReturnType<typeof who>, login: string): 'human' | 'ai' | null => {
    if (c.cls === 'human') return 'human';
    if (c.cls === 'ai_reviewer') {
      if (c.product) products.add(c.product);
      return 'ai';
    }
    if (c.cls === 'unknown_bot') unknown.add(login);
    return null;
  };

  for (const r of bundle.reviews) {
    if (r.userLogin.toLowerCase() === author) continue; // the author is never a reviewer
    if (r.state === 'PENDING') continue;
    const c = who(r.userLogin, r.userType);
    const cls = note(c, r.userLogin);
    if (cls) presence[cls] = true; // an approval with no comments still counts as "reviewed"
    if (cls === 'human') {
      const text = stripQuotes(r.body);
      if (humanSubstantive(text)) {
        if (o.withText) texts.set(`review:${r.id}`, text);
        comments.push({
          key: `review:${r.id}`,
          reviewerClass: 'human',
          authorAssoc: r.authorAssociation,
          outdated: false,
          url: '',
          bodyLen: r.body.length,
          bodyHash: sha(r.body),
          severity: humanSeverity(text),
          category: categorize(text),
        });
      }
    }
  }

  for (const i of bundle.inline) {
    if (i.userLogin.toLowerCase() === author) continue; // author replies are not review
    const c = who(i.userLogin, i.userType);
    const cls = note(c, i.userLogin);
    if (!cls) continue;
    presence[cls] = true;
    if (i.inReplyToId !== null) continue; // thread replies are conversation, not new findings
    const outdated = i.position === null;
    const line = i.line ?? i.originalLine ?? undefined;
    if (cls === 'human') {
      const text = stripQuotes(i.body);
      if (!humanSubstantive(text)) continue;
      if (o.withText) texts.set(`inline:${i.id}`, text);
      comments.push({
        key: `inline:${i.id}`,
        reviewerClass: 'human',
        authorAssoc: i.authorAssociation,
        path: i.path,
        line,
        outdated,
        url: i.htmlUrl,
        bodyLen: i.body.length,
        bodyHash: sha(i.body),
        severity: humanSeverity(text),
        category: categorize(text),
      });
    } else {
      const a: Adapted = adaptAiComment(productId(c.product ?? ''), i.body);
      if (a.skip || a.text.length < 15) continue;
      if (o.withText) texts.set(`inline:${i.id}`, a.text);
      comments.push({
        key: `inline:${i.id}`,
        reviewerClass: 'ai',
        product: c.product,
        authorAssoc: i.authorAssociation,
        path: i.path,
        line,
        outdated,
        url: i.htmlUrl,
        bodyLen: i.body.length,
        bodyHash: sha(i.body),
        severity: a.severity ?? 'medium',
        category: categorize(a.text, a.hint),
      });
    }
  }

  for (const x of bundle.issue) {
    if (x.userLogin.toLowerCase() === author) continue;
    const c = who(x.userLogin, x.userType);
    const cls = note(c, x.userLogin);
    if (!cls) continue;
    presence[cls] = true;
    // AI issue-level comments are walkthroughs/summaries/status: reviewed, but not findings.
    if (cls === 'human') {
      const text = stripQuotes(x.body);
      if (humanSubstantive(text)) {
        if (o.withText) texts.set(`issue:${x.id}`, text);
        comments.push({
          key: `issue:${x.id}`,
          reviewerClass: 'human',
          authorAssoc: x.authorAssociation,
          outdated: false,
          url: x.htmlUrl,
          bodyLen: x.body.length,
          bodyHash: sha(x.body),
          severity: humanSeverity(text),
          category: categorize(text),
        });
      }
    }
  }

  presence.aiProducts = [...products].sort();
  presence.unknownBots = [...unknown].sort();
  return { comments, presence, texts };
}
