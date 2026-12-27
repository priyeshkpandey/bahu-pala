// Single home for weights, thresholds and flags. Core imports these as data.
// Changing any weight/threshold/band => update METHODOLOGY.md in the same commit.
// Load .env for local dev (no-op in prod, where Cloud Run injects env/secrets). Must run before `env` is read.
// Never in the GitHub Action: the runner's checkout may hold the user's own .env.
if (process.env.GITHUB_ACTIONS !== 'true') {
  try {
    process.loadEnvFile('.env');
  } catch {}
}

export const ENGINE_VERSION = '0.2.0';

// Fail closed: in production a missing/short secret would fall back to a public development default
// (which would let anyone forge admin sessions or predict rate-limit hashes).
if (process.env.NODE_ENV === 'production' && (process.env.STORAGE ?? 'memory') === 'gcp') {
  for (const name of ['SESSION_SECRET', 'IP_HASH_PEPPER'] as const) {
    if ((process.env[name] ?? '').length < 16)
      throw new Error(`${name} must be set (>= 16 chars) in production`);
  }
}

/** Secret Manager values often carry a trailing newline (e.g. `openssl ... | gcloud secrets versions add`): always trim. */
const secret = (name: string): string | undefined => process.env[name]?.trim() || undefined;

export const env = {
  port: Number(process.env.PORT ?? 8787),
  storage: (process.env.STORAGE ?? 'memory') as 'memory' | 'gcp',
  githubToken: secret('GITHUB_TOKEN'),
  ipHashPepper: secret('IP_HASH_PEPPER') ?? 'dev-only-pepper',
  publicUrl: process.env.PUBLIC_URL || undefined,
  /** Accepted Scheduler OIDC audiences: PUBLIC_URL plus optional legacy URLs (comma-separated OIDC_EXTRA_AUDIENCES) during a domain move. */
  oidcAudiences: [process.env.PUBLIC_URL, ...(process.env.OIDC_EXTRA_AUDIENCES ?? '').split(',')]
    .map((u) => u?.trim())
    .filter((u): u is string => Boolean(u)),
  oauthClientId: secret('GITHUB_OAUTH_CLIENT_ID'),
  oauthClientSecret: secret('GITHUB_OAUTH_CLIENT_SECRET'),
  adminLogins: (process.env.ADMIN_GITHUB_LOGINS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
  schedulerSa:
    process.env.SCHEDULER_SA_EMAIL ?? 'bahu-pala-scheduler@bahu-pala.iam.gserviceaccount.com',
  gcpProject: process.env.GOOGLE_CLOUD_PROJECT ?? 'bahu-pala',
  bqDataset: process.env.BQ_DATASET ?? 'bahu_pala',
  sessionSecret: secret('SESSION_SECRET') ?? 'dev-only-session-secret',
  smokeSecret: secret('SMOKE_SECRET'),
  anthropicApiKey: secret('ANTHROPIC_API_KEY'),
  fireworksApiKey: secret('FIREWORKS_API_KEY'),
  metricsEnabled: (process.env.METRICS_ENABLED ?? 'true') !== 'false',
};

/** Maximum points each check can contribute to the 0-100 score. */
export const WEIGHTS = {
  C1: 20,
  C2: 15,
  C3: 15,
  C4: 20,
  C5: 25,
  C6: 10,
  C7: 15,
  C8: 10,
  C9: 5,
  C10: 0,
  C11: 5,
  C12: 0,
} as const;

export const THRESHOLDS = {
  /** C1: effective LOC (additions+deletions, noise excluded): 0 pts at/below free, linear to max at/above max. */
  sizeFreeLoc: 200,
  sizeMaxLoc: 2000,
  /** C1: share of C1 weight reserved for the spread bonus. */
  spreadBonusPts: 4,
  spreadTopDirs: 5,
  /** C2: test/source file ratio at or above which no points are given. */
  testRatioOk: 0.5,
  /** C3 points: 1-2 weakening events / 3 or more. */
  weakeningLow: 10,
  weakeningHigh: 15,
  weakeningHighCount: 3,
  /** C4 points. */
  depNonexistentPts: 20,
  depTyposquatPts: 15,
  depNewPkgPts: 12,
  depLowDownloadsPts: 6,
  depNewPkgDays: 30,
  depLowWeeklyDownloads: 100,
  /** C5 points. */
  secretHighPts: 25,
  secretGenericPts: 10,
  secretEntropyMin: 3.5,
  /** C6: per distinct sensitive category. */
  sensitivePerCategoryPts: 3,
  /** C7 points per issue kind (summed, capped by weight). */
  ciPullRequestTargetPts: 15,
  ciCurlPipePts: 12,
  ciPermissionsPts: 6,
  ciUnpinnedPts: 4,
  ciTouchedPts: 3,
  /** C8 points per distinct pattern class. */
  dangerousPerClassPts: 3,
  lintDisableBurst: 3,
  /** C9 points. */
  lockfileMismatchPts: 5,
  lockfileOnlyPts: 2,
  /** C11 points. */
  hygieneNoBodyPts: 2,
  hygieneNoIssuePts: 1,
  hygieneGiantCommitPts: 2,
  hygieneGiantCommitLoc: 1000,
  hygieneMixedPts: 2,
  hygieneBodyMinChars: 20,
  /** Rename/move detection: lines shorter than this (normalized) never count as moved; a moved line counts this fraction of a new one in size math. */
  moveMinChars: 12,
  movedLineWeight: 0.2,
  /** Review-first risk of a file that was only renamed/copied (no content change). */
  pureRenameRisk: 0.5,
  /** Review-first ranking. */
  rankTop: 15,
  top3ShareMinFiles: 6,
} as const;

/** Reviewer comparison (admin analytics). Changing any value => update METHODOLOGY.md ("Comparison methodology"). */
export const COMPARE = {
  version: '1',
  /** A strong match needs the comment line within this many lines of our finding. */
  lineWindow: 5,
  /** Our findings at or above this severity enter the comparison. */
  minSeverity: 'medium' as 'low' | 'medium' | 'high' | 'critical',
  /** Ratios are hidden below this many reviewed PRs (counts are still shown). */
  minReviewedPrsForRatios: 20,
  /** Human review/issue comments shorter than this are not treated as findings. */
  minHumanBodyChars: 25,
  maxCommentPages: 3,
} as const;

/**
 * Comparison LLM assist (admin-only background job). Prices are USD per million tokens, verified 2026-12-01 against
 * Anthropic's current model table (claude-haiku-5-5: $0.10 / $0.50 for prompts up to 100K tokens) and Fireworks' pricing page.
 * Changing a price/budget/limit => update METHODOLOGY.md ("Comparison methodology").
 */
export const LLM = {
  promptVersion: 'compare-v1',
  timeoutMs: 20_000,
  concurrency: 2,
  breakerFailures: 5,
  breakerOpenMs: 5 * 60_000,
  defaultDailyBudgetUsd: 2,
  defaultMonthlyBudgetUsd: 30,
  maxFindings: 30,
  maxComments: 40,
  maxCommentChars: 1200,
  maxEvidenceChars: 120,
  maxOutputTokens: 6000,
  cacheTtlMs: 30 * 86_400_000,
  prices: {
    'anthropic:claude-haiku-5-5': { in: 0.1, out: 0.5 },
    'fireworks:deepseek-v4p1-flash': { in: 0.3, out: 1.2 },
    'fireworks:minimax-m3': { in: 0.3, out: 1.2 },
    'fireworks:glm-5p3-flash': { in: 0.15, out: 0.5 },
    'fireworks:gpt-oss-120b': { in: 0.15, out: 0.6 },
    'fireworks:nemotron-lightning-3p5-30b-a3b': { in: 0.05, out: 0.2 },
  } as Record<string, { in: number; out: number }>,
} as const;

export const BANDS = [
  { name: 'Low', min: 0 },
  { name: 'Moderate', min: 25 },
  { name: 'High', min: 50 },
  { name: 'Critical', min: 75 },
] as const;

/** A critical finding (nonexistent dependency, high-confidence secret) raises the score to at least this. */
export const CRITICAL_FLOOR_SCORE = 50;

export const FILE_RISK_SEVERITY_PTS = {
  info: 0,
  low: 1,
  medium: 3,
  high: 6,
  critical: 10,
} as const;
