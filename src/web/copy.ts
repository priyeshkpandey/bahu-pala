// All marketing/UI copy in one place (editable without touching views).
export const COPY = {
  heroTitle: 'Know where to look first in any pull request',
  detectedPr: 'Pull request detected: full risk report',
  detectedRepo: 'Repository detected: review queue of open pull requests',
  heroSub:
    'Paste a public GitHub PR link. Get a ranked review plan and hard evidence: invented dependencies, leaked secrets, weakened tests. Deterministic checks, no AI judging your PR.',
  inputLabel: 'Public GitHub pull request or repository URL',
  inputPlaceholder: 'https://github.com/owner/repo/pull/123 or https://github.com/owner/repo',
  submit: 'Analyze',
  triageNote:
    'Triage score (metadata only). Secrets and non-existent dependencies are only detectable in a deep analysis, so a low triage score is not a clean bill of health.',
  examplesLabel: 'Try an example',
  privacy: 'We do not store your code. Only derived findings, with secrets masked.',
  aiNote:
    'AI-assisted PRs benefit most from tests, dependency checks and a careful read of the riskiest files.',
} as const;

export const ACTION_CTA = {
  title: 'Put it on every pull request',
  body: 'Add the free GitHub Action: one comment per PR with where to review first and why. It runs in your own runner, so no code or token ever reaches us.',
  snippet: `# .github/workflows/pr-risk-gate.yml
name: PR Risk Gate
on:
  pull_request:
    types: [opened, synchronize, reopened]
permissions:
  contents: read
  pull-requests: write
jobs:
  risk:
    runs-on: ubuntu-latest
    steps:
      - uses: priyeshkpandey/bahu-pala/action@v1
`,
  copied: 'Workflow copied. Save it in your repo and open a PR.',
  demoUrl: 'https://github.com/priyeshkpandey/alumnium-experiments/pull/1',
  docsUrl: 'https://github.com/priyeshkpandey/bahu-pala/tree/main/action',
} as const;

export const ERROR_COPY: Record<string, { title: string; body: string }> = {
  INVALID_URL: {
    title: 'That does not look like a pull request URL',
    body: 'Use a link like https://github.com/owner/repo/pull/123.',
  },
  NOT_A_PR: {
    title: 'That GitHub link is not a pull request',
    body: 'Open the pull request on GitHub and copy its address (it contains /pull/ and a number).',
  },
  NOT_FOUND_OR_PRIVATE: {
    title: 'Pull request not found',
    body: 'Only public repositories are supported in v1. Check the link, or whether the repository is private.',
  },
  RATE_LIMITED: {
    title: 'Slow down a little',
    body: 'You have reached the analysis limit. Try again in a few minutes.',
  },
  GITHUB_RATE_LIMITED: {
    title: 'GitHub is rate limiting us',
    body: 'Try again in a few minutes. Previously analyzed PRs still load instantly.',
  },
  UPSTREAM_ERROR: {
    title: 'GitHub did not answer',
    body: 'This is usually temporary. Please try again.',
  },
  REPORT_NOT_FOUND: {
    title: 'Report not found',
    body: 'This report link does not exist (or has expired). Analyze the pull request again.',
  },
  NOT_A_REPO: {
    title: 'That is not a repository URL',
    body: 'Paste a link like https://github.com/owner/repo to scan its open pull requests.',
  },
  TOO_MANY_SCANS: {
    title: 'Scan limit reached',
    body: 'Repository scans are limited to a few every 10 minutes. Try again shortly; scans of the same repo are reused for 10 minutes.',
  },
  SCAN_BUDGET_LOW: {
    title: 'Scans are paused for now',
    body: 'The shared GitHub quota is low. Try again in a while; single pull request analysis still works.',
  },
  INVALID_CURSOR: {
    title: 'That page link is no longer valid',
    body: 'Rescan the repository to continue.',
  },
  NETWORK: { title: 'Connection problem', body: 'Check your connection and try again.' },
};

/** Stat tile copy templates (editable here; snapshot-tested). `{x}` placeholders are filled from live or baseline values. */
export const STAT_COPY = {
  S1: (v: { ai_pct: number; other_pct: number }) =>
    `[[${v.ai_pct}%]] of AI-assisted PRs change code with no test changes (vs ${v.other_pct}% of others)`,
  S2: (v: { median_pct: number }) =>
    `In the median PR, 3 files hold [[${v.median_pct}%]] of the risk`,
  S3: (v: { count: number }) =>
    `[[${fmtCount(v.count)}]] dependencies that do not exist on npm, PyPI or crates.io were proposed in PRs we scanned`,
  S4: (v: { count: number }) => `[[${fmtCount(v.count)}]] leaked credentials flagged before review`,
  S5: (v: { median: number; median_ai: number | null; median_other: number | null }) =>
    `Median risk score [[${v.median}]]${v.median_ai !== null && v.median_other !== null ? ` · AI-assisted ${v.median_ai} · others ${v.median_other}` : ''}`,
  S6: (v: { check: string; pct: number }) =>
    `Top finding this week: ${CHECK_PHRASE[v.check] ?? v.check} ([[${v.pct}%]] of PRs)`,
  S7: (v: { today: number; last_minutes_ago: number | null }) =>
    `[[${fmtCount(v.today)}]] PRs analyzed today${v.last_minutes_ago !== null ? ` · last one ${v.last_minutes_ago} min ago` : ''}`,
  S8: (v: { reports: number; repos: number }) =>
    `[[${fmtCount(v.reports)}]] PRs across ${fmtCount(v.repos)} repos`,
  ticker: (t: { size: string; language: string; band: string }) =>
    `A ${t.size} ${t.language} PR just scored ${t.band} risk`,
  cta: (n: number) =>
    n > 0
      ? `Be one of the first 100: analyze a PR (${n} / 100 so far)`
      : 'Be one of the first 100: analyze a PR',
  honesty: 'Based on public PRs analyzed by this tool; not a representative survey.',
} as const;

const CHECK_PHRASE: Record<string, string> = {
  C1: 'large changes',
  C2: 'source changes with no tests',
  C3: 'tests weakened',
  C4: 'risky dependencies',
  C5: 'secrets',
  C6: 'sensitive paths touched',
  C7: 'CI or supply-chain changes',
  C8: 'dangerous code patterns',
  C9: 'lockfile mismatch',
  C11: 'thin PR descriptions',
};

/** Under 1,000 exact; then 1.2k+ style. */
export function fmtCount(n: number): string {
  if (n < 1000) return String(n);
  const k = Math.floor(n / 100) / 10;
  return `${k % 1 === 0 ? k.toFixed(0) : k.toFixed(1)}k+`;
}

/** Template text without the [[emphasis]] markers (for sharing and accessibility). */
export const plain = (s: string): string => s.replace(/\[\[|\]\]/g, '');
