import type { CommenterClass } from './types.ts';

/**
 * Known reviewer bots (extend here; admin overrides live in Firestore `botRegistry/overrides`).
 * Logins were observed in real captured PRs (tests/fixtures/reviews). Matching is case-insensitive.
 */
export const AI_REVIEWERS: Array<{ id: string; product: string; logins: string[] }> = [
  { id: 'coderabbit', product: 'CodeRabbit', logins: ['coderabbitai[bot]'] },
  {
    id: 'copilot',
    product: 'GitHub Copilot',
    logins: ['copilot-pull-request-reviewer[bot]', 'copilot', 'copilot-swe-agent[bot]'],
  },
  { id: 'gemini', product: 'Gemini Code Assist', logins: ['gemini-code-assist[bot]'] },
  { id: 'graphite', product: 'Graphite', logins: ['graphite-app[bot]'] },
  { id: 'greptile', product: 'Greptile', logins: ['greptile-apps[bot]'] },
  { id: 'claude', product: 'Claude', logins: ['claude[bot]'] },
  { id: 'qodo', product: 'Qodo', logins: ['qodo-code-review[bot]', 'qodo-merge-pro[bot]'] },
  { id: 'sourcery', product: 'Sourcery', logins: ['sourcery-ai[bot]'] },
  { id: 'cursor', product: 'Cursor Bugbot', logins: ['cursor[bot]'] },
];

/** CI, coverage, deploy, release and housekeeping bots: never findings. */
const OTHER_BOTS = [
  /^github-actions(\[bot\])?$/,
  /^dependabot(\[bot\])?$/,
  /^renovate(\[bot\])?$/,
  /^vercel(\[bot\])?$/,
  /^netlify(\[bot\])?$/,
  /^codecov(\[bot\])?$/,
  /^changeset-bot(\[bot\])?$/,
  /^auto-submit(\[bot\])?$/,
  /^azure-pipelines(\[bot\])?$/,
  /^azure-sdk-automation(\[bot\])?$/,
  /^coveralls(\[bot\])?$/,
  /^sonarcloud(\[bot\])?$/,
  /^release-please(\[bot\])?$/,
  /^codspeed(-hq)?(\[bot\])?$/,
  /^cloudflare-workers-and-pages(\[bot\])?$/,
  /^stale(\[bot\])?$/,
  /^allcontributors(\[bot\])?$/,
  /^pre-commit-ci(\[bot\])?$/,
  /^linear(\[bot\])?$/,
  /^socket-security(\[bot\])?$/,
];

export function classifyLogin(
  login: string,
  type: string,
  overrides: Record<
    string,
    { class: CommenterClass | 'ai_reviewer' | 'other_bot' | 'human'; product?: string }
  > = {},
): { cls: CommenterClass; product?: string } {
  const lc = login.toLowerCase();
  const o = overrides[lc];
  if (o) return { cls: o.class as CommenterClass, product: o.product ?? login };
  for (const a of AI_REVIEWERS)
    if (a.logins.includes(lc)) return { cls: 'ai_reviewer', product: a.product };
  if (OTHER_BOTS.some((re) => re.test(lc))) return { cls: 'other_bot' };
  if (type === 'Bot' || lc.endsWith('[bot]')) return { cls: 'unknown_bot' };
  return { cls: 'human' };
}

export const productId = (product: string): string =>
  AI_REVIEWERS.find((a) => a.product === product)?.id ?? 'generic';
