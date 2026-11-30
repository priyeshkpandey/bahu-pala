import type { AiSignal, Check, PrInput } from '../types.ts';
import { mk } from './util.ts';

const AI_NAMES =
  'claude|copilot|chatgpt|openai|gemini|codex|cursor|devin|aider|windsurf|cody|jules|amazon q|codewhisperer|tabnine';
const COAUTHOR = new RegExp(`co-authored-by:[^\\n]*(?:${AI_NAMES})`, 'i');
const GEN_WITH =
  /(?:generated (?:with|by|using)|written (?:with|by)|created (?:with|by))[^\n]{0,40}(?:claude|copilot|chatgpt|gemini|codex|cursor|devin|aider|windsurf|ai\b)/i;
const BRANCH = /^(?:claude|copilot|codex|cursor|jules|devin|aider|openai|ai)\//i;
const AI_BOT_LOGINS =
  /^(?:copilot(?:-swe-agent)?|devin-ai-integration|claude|openai-codex|google-labs-jules|cursor)(?:\[bot\])?$/i;
const BODY_AI =
  /\b(?:an? AI (?:maintainer|agent|assistant|bot|coding)|AI-generated|(?:generated|written|authored) by (?:an? )?(?:AI|LLM))\b/i;
const NON_AI_BOTS =
  /^(?:github-actions|github-merge-queue|release-please|changeset-bot|web-flow|pre-commit-ci|allcontributors|codecov|netlify|vercel)(?:\[bot\])?$/i;
const DEP_BOT_LOGINS = /^(?:dependabot|renovate|greenkeeper|snyk-bot|pyup-bot|depfu)(?:\[bot\])?$/i;

export function isDepBot(input: PrInput): boolean {
  return DEP_BOT_LOGINS.test(input.meta.authorLogin);
}

export function detectAiSignals(input: PrInput): AiSignal[] {
  const out: AiSignal[] = [];
  const m = input.meta;
  if (AI_BOT_LOGINS.test(m.authorLogin))
    out.push({ kind: 'bot-author', detail: 'AI agent account' });
  else if (
    m.authorType === 'Bot' &&
    !DEP_BOT_LOGINS.test(m.authorLogin) &&
    !NON_AI_BOTS.test(m.authorLogin)
  ) {
    out.push({ kind: 'bot-author', detail: 'bot account (not necessarily AI)' });
  }
  if (BRANCH.test(m.headRef)) out.push({ kind: 'branch', detail: m.headRef.split('/')[0] ?? '' });
  for (const c of input.commits) {
    const co = COAUTHOR.exec(c.message);
    if (co) out.push({ kind: 'co-author', detail: 'AI co-author trailer in a commit' });
    else if (GEN_WITH.test(c.message))
      out.push({ kind: 'generated-with', detail: 'AI "generated with" note in a commit' });
  }
  if (GEN_WITH.test(input.body) || COAUTHOR.test(input.body) || BODY_AI.test(input.body)) {
    out.push({ kind: 'body', detail: 'AI attribution in the PR description' });
  }
  const seen = new Set<string>();
  return out.filter((s) => {
    const k = `${s.kind}:${s.detail}`;
    return seen.has(k) ? false : (seen.add(k), true);
  });
}

// Informational only: never adds score. Neutral wording: this is not a judgement of AI use.
export const c10Ai: Check = {
  id: 'C10',
  requires: 'meta',
  run(input) {
    const signals = detectAiSignals(input);
    if (signals.length === 0) return [];
    return [
      mk('C10', 'info', 'AI-assisted authorship signals detected', {
        evidence: signals.map((s) => s.detail).join('; '),
        why: 'AI-assisted PRs benefit most from tests, dependency verification and a careful read of the highest-risk files.',
        verify: 'Ask the author which parts were generated and how they were verified.',
      }),
    ];
  },
};
