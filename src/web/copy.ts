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
