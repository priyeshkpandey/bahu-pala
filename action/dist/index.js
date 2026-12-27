import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);

// action/src/run.ts
import { appendFileSync, readFileSync } from "node:fs";

// src/server/config.ts
if (process.env.GITHUB_ACTIONS !== "true") {
  try {
    process.loadEnvFile(".env");
  } catch {
  }
}
var ENGINE_VERSION = "0.2.0";
if (process.env.NODE_ENV === "production" && (process.env.STORAGE ?? "memory") === "gcp") {
  for (const name of ["SESSION_SECRET", "IP_HASH_PEPPER"]) {
    if ((process.env[name] ?? "").length < 16)
      throw new Error(`${name} must be set (>= 16 chars) in production`);
  }
}
var secret = (name) => process.env[name]?.trim() || void 0;
var env = {
  port: Number(process.env.PORT ?? 8787),
  storage: process.env.STORAGE ?? "memory",
  githubToken: secret("GITHUB_TOKEN"),
  ipHashPepper: secret("IP_HASH_PEPPER") ?? "dev-only-pepper",
  publicUrl: process.env.PUBLIC_URL || void 0,
  /** Accepted Scheduler OIDC audiences: PUBLIC_URL plus optional legacy URLs (comma-separated OIDC_EXTRA_AUDIENCES) during a domain move. */
  oidcAudiences: [process.env.PUBLIC_URL, ...(process.env.OIDC_EXTRA_AUDIENCES ?? "").split(",")].map((u) => u?.trim()).filter((u) => Boolean(u)),
  oauthClientId: secret("GITHUB_OAUTH_CLIENT_ID"),
  oauthClientSecret: secret("GITHUB_OAUTH_CLIENT_SECRET"),
  adminLogins: (process.env.ADMIN_GITHUB_LOGINS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean),
  schedulerSa: process.env.SCHEDULER_SA_EMAIL ?? "bahu-pala-scheduler@bahu-pala.iam.gserviceaccount.com",
  gcpProject: process.env.GOOGLE_CLOUD_PROJECT ?? "bahu-pala",
  bqDataset: process.env.BQ_DATASET ?? "bahu_pala",
  sessionSecret: secret("SESSION_SECRET") ?? "dev-only-session-secret",
  smokeSecret: secret("SMOKE_SECRET"),
  anthropicApiKey: secret("ANTHROPIC_API_KEY"),
  fireworksApiKey: secret("FIREWORKS_API_KEY"),
  metricsEnabled: (process.env.METRICS_ENABLED ?? "true") !== "false"
};
var WEIGHTS = {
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
  C12: 0
};
var THRESHOLDS = {
  /** C1: effective LOC (additions+deletions, noise excluded): 0 pts at/below free, linear to max at/above max. */
  sizeFreeLoc: 200,
  sizeMaxLoc: 2e3,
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
  hygieneGiantCommitLoc: 1e3,
  hygieneMixedPts: 2,
  hygieneBodyMinChars: 20,
  /** Rename/move detection: lines shorter than this (normalized) never count as moved; a moved line counts this fraction of a new one in size math. */
  moveMinChars: 12,
  movedLineWeight: 0.2,
  /** Review-first risk of a file that was only renamed/copied (no content change). */
  pureRenameRisk: 0.5,
  /** Review-first ranking. */
  rankTop: 15,
  top3ShareMinFiles: 6
};
var COMPARE = {
  version: "1",
  /** A strong match needs the comment line within this many lines of our finding. */
  lineWindow: 5,
  /** Our findings at or above this severity enter the comparison. */
  minSeverity: "medium",
  /** Ratios are hidden below this many reviewed PRs (counts are still shown). */
  minReviewedPrsForRatios: 20,
  /** Human review/issue comments shorter than this are not treated as findings. */
  minHumanBodyChars: 25,
  maxCommentPages: 3
};
var LLM = {
  promptVersion: "compare-v1",
  timeoutMs: 2e4,
  concurrency: 2,
  breakerFailures: 5,
  breakerOpenMs: 5 * 6e4,
  defaultDailyBudgetUsd: 2,
  defaultMonthlyBudgetUsd: 30,
  maxFindings: 30,
  maxComments: 40,
  maxCommentChars: 1200,
  maxEvidenceChars: 120,
  maxOutputTokens: 6e3,
  cacheTtlMs: 30 * 864e5,
  prices: {
    "anthropic:claude-haiku-5-5": { in: 0.1, out: 0.5 },
    "fireworks:deepseek-v4p1-flash": { in: 0.3, out: 1.2 },
    "fireworks:minimax-m3": { in: 0.3, out: 1.2 },
    "fireworks:glm-5p3-flash": { in: 0.15, out: 0.5 },
    "fireworks:gpt-oss-120b": { in: 0.15, out: 0.6 },
    "fireworks:nemotron-lightning-3p5-30b-a3b": { in: 0.05, out: 0.2 }
  }
};
var BANDS = [
  { name: "Low", min: 0 },
  { name: "Moderate", min: 25 },
  { name: "High", min: 50 },
  { name: "Critical", min: 75 }
];
var CRITICAL_FLOOR_SCORE = 50;
var FILE_RISK_SEVERITY_PTS = {
  info: 0,
  low: 1,
  medium: 3,
  high: 6,
  critical: 10
};

// src/core/checklist.ts
var ORDER = ["critical", "high", "medium", "low", "info"];
var TEXT = {
  C1: () => 'Split or skim: read the "Review first" files before the long tail.',
  C2: () => "Confirm new/changed behavior is covered by tests (existing or added).",
  C3: () => "Check every removed or skipped test was obsolete, not inconvenient.",
  C4: (f) => `Verify each new dependency exists and is the intended package (${f.length} flagged).`,
  C5: () => "Rotate any exposed credential and purge it from git history.",
  C6: (f) => `Get an owner of the touched sensitive areas to review (${[...new Set(f.map((x) => x.title.replace("Sensitive area touched: ", "")))].join(", ")}).`,
  C7: () => "Read CI/workflow changes in full; confirm no untrusted code runs with secrets.",
  C8: () => "Inspect flagged code patterns for injection, TLS and sanitization issues.",
  C9: () => "Make sure manifest and lockfile changes match.",
  C10: () => "Ask how generated parts were verified; focus on tests and dependencies.",
  C11: () => "Ask the author for context: what, why, linked issue, how tested.",
  C12: () => "Skim generated/lock files for surprises."
};
function buildChecklist(findings, partial) {
  const items = [];
  const byCheck = /* @__PURE__ */ new Map();
  for (const f of findings) byCheck.set(f.checkId, [...byCheck.get(f.checkId) ?? [], f]);
  const rank = (fs) => Math.min(...fs.map((f) => ORDER.indexOf(f.severity)));
  const groups = [...byCheck].sort(
    (a, b) => rank(a[1]) - rank(b[1]) || a[0].localeCompare(b[0], "en", { numeric: true })
  );
  for (const [id, fs] of groups) {
    const t = TEXT[id];
    if (t) items.push({ checkId: id, text: t(fs) });
  }
  if (partial)
    items.push({
      checkId: "general",
      text: "This PR is large: only part of it was analyzed. Review the remaining files manually."
    });
  items.push({ checkId: "general", text: 'Work through the files in the "Review first" order.' });
  return items;
}

// src/core/classify-files.ts
var SOURCE_EXT = /\.(?:[cm]?[jt]sx?|py|go|java|kt|kts|scala|rs|rb|cs|php|swift|m|mm|c|cc|cpp|h|hpp|sh|bash|sql|vue|svelte|dart|ex|exs|lua|pl|r)$/i;
var DOC_EXT = /\.(?:md|mdx|rst|txt|adoc)$/i;
var LOCKFILES = /* @__PURE__ */ new Set([
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lockb",
  "bun.lock",
  "cargo.lock",
  "go.sum",
  "poetry.lock",
  "uv.lock",
  "pdm.lock",
  "pipfile.lock",
  "gemfile.lock",
  "composer.lock",
  "packages.lock.json",
  "gradle.lockfile"
]);
var MANIFESTS = /* @__PURE__ */ new Set([
  "package.json",
  "cargo.toml",
  "go.mod",
  "pyproject.toml",
  "gemfile",
  "composer.json",
  "pipfile"
]);
var TEST_PATH = [
  /(^|\/)(tests?|__tests__|specs?|e2e|__mocks__)\//i,
  /\.(test|spec)\.[cm]?[jt]sx?$/i,
  /(^|\/)test_[^/]+\.py$/i,
  /_test\.(py|go|rs|rb|exs?)$/i,
  /(^|\/)[^/]*(Test|Tests|IT|Spec)\.(java|kt|scala|cs|swift|php)$/,
  /_spec\.rb$/i
];
var GENERATED_PATH = [
  /(^|\/)(node_modules|vendor|third_party|third-party|dist|build|out|\.next|coverage|__snapshots__)\//i,
  /\.min\.(js|css)$/i,
  /\.(map|snap)$/i,
  /\.pb\.go$/i,
  /_pb2(_grpc)?\.pyi?$/i,
  /\.generated\.[a-z]+$/i,
  /(^|\/)[^/]*\.g\.dart$/i
];
var SENSITIVE = [
  [
    "auth",
    /(^|[/._-])(auth|authn|authz|login|logout|oauth|oidc|saml|session|sessions|jwt|passport|permission|permissions|rbac|acl|sso|csrf)([/._-]|$)/i
  ],
  [
    "crypto",
    /(^|[/._-])(crypto|cryptography|encrypt|encryption|decrypt|cipher|signing|signature|tls|ssl|cert|certs|certificate|keystore|kms)([/._-]|$)/i
  ],
  [
    "payments",
    /(^|[/._-])(payment|payments|billing|stripe|paypal|checkout|invoice|invoices|subscription|subscriptions)([/._-]|$)/i
  ],
  ["migrations", /(^|\/)(migrations?|db\/migrate|alembic\/versions)\//i],
  ["infra", /(\.tf$|\.tfvars$|(^|\/)(terraform|k8s|kubernetes|helm|charts|pulumi|ansible)\/)/i],
  [
    "ci",
    /(^|\/)(\.github\/workflows\/|\.gitlab-ci\.yml$|jenkinsfile$|\.circleci\/|azure-pipelines\.yml$|\.buildkite\/)/i
  ],
  ["docker", /(^|\/)(dockerfile[^/]*|docker-compose[^/]*\.ya?ml|\.dockerignore)$/i],
  ["env", /(^|\/)\.env(\.(?!example$|sample$|template$)[^/]*)?$/i]
];
var CI_CONFIG = /(^|\/)(\.github\/(workflows|actions)\/|\.gitlab-ci\.yml$|jenkinsfile$|\.circleci\/|azure-pipelines\.yml$|\.buildkite\/)/i;
function baseName(path) {
  const i = path.lastIndexOf("/");
  return i === -1 ? path : path.slice(i + 1);
}
function dirName(path) {
  const i = path.lastIndexOf("/");
  return i === -1 ? "" : path.slice(0, i);
}
function classifyFile(path) {
  const name = baseName(path).toLowerCase();
  const isTest = TEST_PATH.some((re) => re.test(path));
  const isLockfile = LOCKFILES.has(name);
  const isGenerated = isLockfile || GENERATED_PATH.some((re) => re.test(path));
  const isDoc = DOC_EXT.test(path);
  const isSource = SOURCE_EXT.test(path) && !isTest && !isGenerated;
  const sensitive = isTest || isDoc || isGenerated ? [] : SENSITIVE.filter(([, re]) => re.test(path)).map(([c]) => c);
  return {
    isTest,
    isSource,
    isDoc,
    isLockfile,
    isGenerated,
    isManifest: MANIFESTS.has(name) || /^requirements[^/]*\.txt$/.test(name),
    isCiConfig: CI_CONFIG.test(path),
    sensitive
  };
}

// src/core/diff-parser.ts
var MAX_LINE_CHARS = 2e3;
var HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
function parsePatch(patch) {
  const out = { added: [], removed: [] };
  if (!patch) return out;
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  for (const raw of patch.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.startsWith("@@")) {
      const m = HUNK_RE.exec(line);
      if (m) {
        oldLine = Number(m[1]);
        newLine = Number(m[2]);
        inHunk = true;
      }
      continue;
    }
    if (!inHunk) continue;
    const c = line[0];
    if (c === "+") {
      out.added.push({ line: newLine++, text: line.slice(1, MAX_LINE_CHARS + 1) });
    } else if (c === "-") {
      out.removed.push({ line: oldLine++, text: line.slice(1, MAX_LINE_CHARS + 1) });
    } else if (c === "\\") {
    } else {
      oldLine++;
      newLine++;
    }
  }
  return out;
}

// src/core/moves.ts
var isPureRename = (f) => (f.status === "renamed" || f.status === "copied") && f.additions === 0 && f.deletions === 0;
var MAX_LINES = 2e5;
var norm = (s) => s.replace(/\s+/g, " ").trim();
var addTo = (m, path, line) => {
  const set = m.get(path);
  if (set) set.add(line);
  else m.set(path, /* @__PURE__ */ new Set([line]));
};
var cache = /* @__PURE__ */ new WeakMap();
function detectMoves(input2) {
  const hit = cache.get(input2);
  if (hit) return hit;
  const info = {
    pureRenames: /* @__PURE__ */ new Set(),
    movedAdds: /* @__PURE__ */ new Map(),
    movedDels: /* @__PURE__ */ new Map(),
    movedRemovedLines: /* @__PURE__ */ new Map(),
    movedAddedLines: /* @__PURE__ */ new Map(),
    totalMoved: 0
  };
  const removed = /* @__PURE__ */ new Map();
  const parsedFiles = [];
  let seen = 0;
  for (const f of input2.files) {
    if (isPureRename(f)) info.pureRenames.add(f.path);
    if (!f.patch || classifyFile(f.path).isGenerated) continue;
    const p = parsePatch(f.patch);
    seen += p.added.length + p.removed.length;
    if (seen > MAX_LINES) break;
    for (const r of p.removed) {
      const n = norm(r.text);
      if (n.length < THRESHOLDS.moveMinChars) continue;
      const entry = { path: f.path, line: r.line };
      const stack = removed.get(n);
      if (stack) stack.push(entry);
      else removed.set(n, [entry]);
    }
    parsedFiles.push({
      path: f.path,
      added: p.added.map((a) => ({ n: norm(a.text), line: a.line }))
    });
  }
  for (const pf of parsedFiles) {
    for (const { n, line } of pf.added) {
      if (n.length < THRESHOLDS.moveMinChars) continue;
      const from = removed.get(n)?.pop();
      if (from === void 0) continue;
      info.movedAdds.set(pf.path, (info.movedAdds.get(pf.path) ?? 0) + 1);
      info.movedDels.set(from.path, (info.movedDels.get(from.path) ?? 0) + 1);
      addTo(info.movedAddedLines, pf.path, line);
      addTo(info.movedRemovedLines, from.path, from.line);
      info.totalMoved++;
    }
  }
  cache.set(input2, info);
  return info;
}
function discountedChange(f, m) {
  const moved = (m.movedAdds.get(f.path) ?? 0) + (m.movedDels.get(f.path) ?? 0);
  return f.additions + f.deletions - moved * (1 - THRESHOLDS.movedLineWeight);
}

// src/core/secret-patterns.ts
var SECRET_PATTERNS = [
  {
    id: "aws-access-key",
    re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    confidence: "high",
    label: "AWS access key id"
  },
  {
    id: "github-token",
    re: /\bgh[pousr]_[A-Za-z0-9]{36,255}\b/g,
    confidence: "high",
    label: "GitHub token"
  },
  {
    id: "github-pat",
    re: /\bgithub_pat_[A-Za-z0-9_]{50,255}\b/g,
    confidence: "high",
    label: "GitHub fine-grained token"
  },
  {
    id: "slack-token",
    re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
    confidence: "high",
    label: "Slack token"
  },
  {
    id: "stripe-live",
    re: /\b[sr]k_live_[A-Za-z0-9]{16,}\b/g,
    confidence: "high",
    label: "Stripe live key"
  },
  {
    id: "private-key",
    re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g,
    confidence: "high",
    label: "Private key block"
  },
  {
    id: "google-api-key",
    re: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    confidence: "high",
    label: "Google API key"
  },
  {
    id: "anthropic-key",
    re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g,
    confidence: "high",
    label: "Anthropic API key"
  },
  {
    id: "openai-key",
    re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{40,}\b/g,
    confidence: "high",
    label: "OpenAI-style API key"
  }
];
var GENERIC_SECRET_RE = /(?:key|secret|token|passw(?:or)?d|credential)[\w-]*["']?\s*[:=]\s*["']([A-Za-z0-9/+_=-]{20,})["']/gi;
var PLACEHOLDER_RE = /(example|sample|placeholder|changeme|change_me|your[_-]|xxxx|dummy|fake|test|<.*>|\$\{|%\(|process\.env|os\.environ)/i;
function shannonEntropy(s) {
  const counts = /* @__PURE__ */ new Map();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

// src/core/redact.ts
function maskSecret(secret2) {
  return `${secret2.slice(0, 4)}\u2026[${secret2.length}]`;
}
function clip(text, max = 120) {
  const t = text.trim().replace(/\s+/g, " ");
  return t.length <= max ? t : `${t.slice(0, max - 1)}\u2026`;
}
function scrub(text, max = 120) {
  let out = text;
  for (const p of SECRET_PATTERNS) out = out.replace(p.re, (m) => maskSecret(m));
  out = out.replace(
    new RegExp(GENERIC_SECRET_RE.source, GENERIC_SECRET_RE.flags),
    (whole, value) => whole.replace(value, maskSecret(value))
  );
  return clip(out, max);
}

// src/core/checks/util.ts
function mk(checkId, severity, title, rest) {
  return {
    checkId,
    severity,
    file: rest.file,
    line: rest.line,
    title,
    evidence: scrub(rest.evidence ?? ""),
    whyItMatters: rest.why,
    whatToVerify: rest.verify,
    points: rest.points ?? 0
  };
}
function pointsOnFirst(findings, points) {
  return findings.map((f, i) => ({ ...f, points: i === 0 ? points : 0 }));
}
function parsed(file) {
  return parsePatch(file.patch);
}
function effectiveLoc(input2) {
  const moves = detectMoves(input2);
  let loc = 0;
  for (const f of input2.files) {
    if (!classifyFile(f.path).isGenerated) loc += discountedChange(f, moves);
  }
  return Math.round(loc);
}
function hasPatches(input2) {
  return input2.files.some((f) => f.patch !== void 0);
}

// src/core/checks/c10-ai.ts
var AI_NAMES = "claude|copilot|chatgpt|openai|gemini|codex|cursor|devin|aider|windsurf|cody|jules|amazon q|codewhisperer|tabnine";
var COAUTHOR = new RegExp(`co-authored-by:[^\\n]*(?:${AI_NAMES})`, "i");
var GEN_WITH = /(?:generated (?:with|by|using)|written (?:with|by)|created (?:with|by))[^\n]{0,40}(?:claude|copilot|chatgpt|gemini|codex|cursor|devin|aider|windsurf|ai\b)/i;
var BRANCH = /^(?:claude|copilot|codex|cursor|jules|devin|aider|openai|ai)\//i;
var AI_BOT_LOGINS = /^(?:copilot(?:-swe-agent)?|devin-ai-integration|claude|openai-codex|google-labs-jules|cursor)(?:\[bot\])?$/i;
var BODY_AI = /\b(?:an? AI (?:maintainer|agent|assistant|bot|coding)|AI-generated|(?:generated|written|authored) by (?:an? )?(?:AI|LLM))\b/i;
var NON_AI_BOTS = /^(?:github-actions|github-merge-queue|release-please|changeset-bot|web-flow|pre-commit-ci|allcontributors|codecov|netlify|vercel)(?:\[bot\])?$/i;
var DEP_BOT_LOGINS = /^(?:dependabot|renovate|greenkeeper|snyk-bot|pyup-bot|depfu)(?:\[bot\])?$/i;
function isDepBot(input2) {
  return DEP_BOT_LOGINS.test(input2.meta.authorLogin);
}
function detectAiSignals(input2) {
  const out = [];
  const m = input2.meta;
  if (AI_BOT_LOGINS.test(m.authorLogin))
    out.push({ kind: "bot-author", detail: "AI agent account" });
  else if (m.authorType === "Bot" && !DEP_BOT_LOGINS.test(m.authorLogin) && !NON_AI_BOTS.test(m.authorLogin)) {
    out.push({ kind: "bot-author", detail: "bot account (not necessarily AI)" });
  }
  if (BRANCH.test(m.headRef)) out.push({ kind: "branch", detail: m.headRef.split("/")[0] ?? "" });
  for (const c of input2.commits) {
    const co = COAUTHOR.exec(c.message);
    if (co) out.push({ kind: "co-author", detail: "AI co-author trailer in a commit" });
    else if (GEN_WITH.test(c.message))
      out.push({ kind: "generated-with", detail: 'AI "generated with" note in a commit' });
  }
  if (GEN_WITH.test(input2.body) || COAUTHOR.test(input2.body) || BODY_AI.test(input2.body)) {
    out.push({ kind: "body", detail: "AI attribution in the PR description" });
  }
  const seen = /* @__PURE__ */ new Set();
  return out.filter((s) => {
    const k = `${s.kind}:${s.detail}`;
    return seen.has(k) ? false : (seen.add(k), true);
  });
}
var c10Ai = {
  id: "C10",
  requires: "meta",
  run(input2) {
    const signals = detectAiSignals(input2);
    if (signals.length === 0) return [];
    return [
      mk("C10", "info", "AI-assisted authorship signals detected", {
        evidence: signals.map((s) => s.detail).join("; "),
        why: "AI-assisted PRs benefit most from tests, dependency verification and a careful read of the highest-risk files.",
        verify: "Ask the author which parts were generated and how they were verified."
      })
    ];
  }
};

// src/core/checks/c12-noise.ts
function noiseFiles(paths) {
  return paths.filter((p) => classifyFile(p).isGenerated);
}
var c12Noise = {
  id: "C12",
  requires: "meta",
  run(input2) {
    const noisy = input2.files.filter((f) => classifyFile(f.path).isGenerated);
    if (noisy.length === 0) return [];
    const lines = noisy.reduce((n, f) => n + f.additions + f.deletions, 0);
    return [
      mk(
        "C12",
        "info",
        `${noisy.length} generated/vendored/lock files excluded from size and ranking (${lines} lines)`,
        {
          evidence: noisy.slice(0, 3).map((f) => f.path).join(", "),
          why: "Generated and vendored files inflate the diff without needing line-by-line review.",
          verify: "Skim them for unexpected changes (e.g. a surprise dependency in a lockfile)."
        }
      )
    ];
  }
};

// src/core/checks/c01-size.ts
var c01Size = {
  id: "C1",
  requires: "meta",
  run(input2) {
    const loc = effectiveLoc(input2);
    const real = input2.files.filter((f) => !classifyFile(f.path).isGenerated);
    const dirs = new Set(
      real.map((f) => f.path.includes("/") ? f.path.split("/")[0] ?? "" : "")
    );
    const spreadDirs = dirs.size;
    const sizeMax = WEIGHTS.C1 - THRESHOLDS.spreadBonusPts;
    const sizePts = loc <= THRESHOLDS.sizeFreeLoc ? 0 : Math.min(sizeMax, (loc - THRESHOLDS.sizeFreeLoc) / (THRESHOLDS.sizeMaxLoc - THRESHOLDS.sizeFreeLoc) * sizeMax);
    const spreadPts = spreadDirs > THRESHOLDS.spreadTopDirs ? THRESHOLDS.spreadBonusPts : 0;
    const points = Math.round((sizePts + spreadPts) * 10) / 10;
    if (points === 0) return [];
    const severity = points >= 14 ? "high" : points >= 7 ? "medium" : "low";
    return [
      mk("C1", severity, `Large change: ${loc} effective lines across ${real.length} files`, {
        evidence: `${loc} changed lines (generated/lock files excluded); ${spreadDirs} top-level areas touched`,
        why: "Review quality drops sharply with diff size; bugs hide in large, wide changes.",
        verify: 'Ask for the change to be split, or review the "Review first" files before the rest.',
        points
      })
    ];
  }
};

// src/core/checks/c02-tests.ts
var c02Tests = {
  id: "C2",
  requires: "meta",
  run(input2) {
    const classes = input2.files.filter((f) => !isPureRename(f)).map((f) => ({ f, c: classifyFile(f.path) }));
    const src = classes.filter((x) => x.c.isSource);
    const tests = classes.filter((x) => x.c.isTest);
    if (src.length === 0) return [];
    if (tests.length === 0) {
      return [
        mk(
          "C2",
          "medium",
          `Source code changed with no test changes (${src.length} source files)`,
          {
            evidence: `${src.length} source files, 0 test files modified`,
            why: "Untested changes are the most common path for regressions, and AI-assisted code is often submitted without tests.",
            verify: "Confirm behavior is covered by existing tests, or ask for tests covering the new paths.",
            points: WEIGHTS.C2
          }
        )
      ];
    }
    const ratio = tests.length / src.length;
    if (ratio >= THRESHOLDS.testRatioOk) return [];
    const points = Math.round(WEIGHTS.C2 * (1 - ratio / THRESHOLDS.testRatioOk) * 10) / 10;
    return [
      mk(
        "C2",
        "low",
        `Few test changes relative to source (${tests.length} test vs ${src.length} source files)`,
        {
          evidence: `test/source ratio ${ratio.toFixed(2)} (< ${THRESHOLDS.testRatioOk})`,
          why: "A low test-to-source ratio suggests parts of the change are not exercised.",
          verify: "Check that the riskiest source files have matching test coverage.",
          points
        }
      )
    ];
  }
};

// src/core/checks/c03-weakening.ts
var ASSERT_RE = /\b(?:expect\s*\(|assert(?:[A-Z]\w*)?\s*\(|assert\s+|should\.|t\.(?:Error|Fatal|Errorf|Fatalf)\s*\(|require\.\w+\s*\()/;
var TEST_DECL_RE = /(?:^\s*(?:it|test|describe)(?:\.\w+)?\s*\(|^\s*def\s+test_|^\s*func\s+Test\w+|^\s*(?:async\s+)?fn\s+test_|@Test\b|^\s*#\[test\])/;
var SKIP_RE = /(?:\b(?:it|test|describe)\.skip\s*\(|\bx(?:it|describe|test)\s*\(|@Ignore\b|@Disabled\b|pytest\.mark\.skip|pytest\.skip\s*\(|\bt\.Skip(?:f|Now)?\s*\(|\bskipTest\s*\(|@unittest\.skip|#\[ignore\])/;
var c03Weakening = {
  id: "C3",
  requires: "patch",
  run(input2) {
    const findings = [];
    const moves = detectMoves(input2);
    let events = 0;
    for (const file of input2.files) {
      if (!classifyFile(file.path).isTest) continue;
      if (file.patch === void 0) {
        if (file.status === "removed") {
          events++;
          findings.push(
            mk("C3", "high", "Test file deleted", {
              file: file.path,
              evidence: `${file.path} removed (${file.deletions} lines)`,
              why: "Deleting tests removes safety nets; sometimes done to make a failing build pass.",
              verify: "Confirm the behavior it covered is tested elsewhere or intentionally gone."
            })
          );
        }
        continue;
      }
      const { added, removed: allRemoved } = parsed(file);
      const movedOut = moves.movedRemovedLines.get(file.path);
      const movedIn = moves.movedAddedLines.get(file.path);
      const removed = allRemoved.filter((l) => !movedOut?.has(l.line));
      const addedStay = added.filter((l) => !movedIn?.has(l.line));
      const count = (lines, re) => lines.filter((l) => re.test(l.text)).length;
      const netAssert = Math.max(0, count(removed, ASSERT_RE) - count(addedStay, ASSERT_RE));
      const netTests = Math.max(0, count(removed, TEST_DECL_RE) - count(addedStay, TEST_DECL_RE));
      const skips = added.filter((l) => SKIP_RE.test(l.text));
      if (netTests > 0 || file.status === "removed") {
        events += Math.max(1, netTests);
        findings.push(
          mk("C3", "high", `Tests removed (${Math.max(1, netTests)})`, {
            file: file.path,
            line: removed.find((l) => TEST_DECL_RE.test(l.text))?.line,
            evidence: removed.find((l) => TEST_DECL_RE.test(l.text))?.text ?? file.path,
            why: "Net removal of test cases lowers coverage and can hide regressions.",
            verify: "Check the removed tests were obsolete, not inconvenient."
          })
        );
      } else if (netAssert > 0) {
        events += netAssert;
        findings.push(
          mk("C3", "medium", `Assertions removed (${netAssert} net)`, {
            file: file.path,
            line: removed.find((l) => ASSERT_RE.test(l.text))?.line,
            evidence: removed.find((l) => ASSERT_RE.test(l.text))?.text ?? "",
            why: "Removing assertions makes tests pass more easily while verifying less.",
            verify: "Confirm each removed assertion was redundant."
          })
        );
      }
      for (const s of skips) {
        events++;
        findings.push(
          mk("C3", "high", "Test skipped or disabled", {
            file: file.path,
            line: s.line,
            evidence: s.text,
            why: "Skipped tests silently stop protecting the code they cover.",
            verify: "Is there a tracked reason and plan to re-enable it?"
          })
        );
      }
    }
    if (events === 0) return [];
    return pointsOnFirst(
      findings,
      events >= THRESHOLDS.weakeningHighCount ? THRESHOLDS.weakeningHigh : THRESHOLDS.weakeningLow
    );
  }
};

// src/core/data/popular-packages.ts
var POPULAR = {
  npm: [
    "react",
    "react-dom",
    "lodash",
    "express",
    "axios",
    "chalk",
    "commander",
    "moment",
    "debug",
    "async",
    "request",
    "underscore",
    "bluebird",
    "webpack",
    "typescript",
    "eslint",
    "prettier",
    "jest",
    "mocha",
    "chai",
    "vue",
    "angular",
    "next",
    "nuxt",
    "svelte",
    "rxjs",
    "tslib",
    "uuid",
    "dotenv",
    "cors",
    "body-parser",
    "cookie-parser",
    "express-session",
    "passport",
    "jsonwebtoken",
    "bcrypt",
    "bcryptjs",
    "mongoose",
    "mongodb",
    "mysql",
    "mysql2",
    "pg",
    "redis",
    "ioredis",
    "sequelize",
    "typeorm",
    "prisma",
    "knex",
    "socket.io",
    "ws",
    "node-fetch",
    "cross-env",
    "rimraf",
    "glob",
    "minimist",
    "yargs",
    "inquirer",
    "ora",
    "semver",
    "fs-extra",
    "mkdirp",
    "colors",
    "classnames",
    "prop-types",
    "redux",
    "react-redux",
    "react-router",
    "react-router-dom",
    "styled-components",
    "tailwindcss",
    "postcss",
    "autoprefixer",
    "sass",
    "less",
    "babel-core",
    "babel-loader",
    "vite",
    "rollup",
    "esbuild",
    "parcel",
    "nodemon",
    "pm2",
    "jquery",
    "bootstrap",
    "d3",
    "three",
    "echarts",
    "dayjs",
    "date-fns",
    "ramda",
    "immer",
    "zod",
    "joi",
    "yup",
    "ajv",
    "cheerio",
    "puppeteer",
    "playwright",
    "cypress",
    "supertest",
    "sinon",
    "husky",
    "lint-staged",
    "dompurify",
    "helmet",
    "morgan",
    "multer",
    "formidable",
    "handlebars",
    "ejs",
    "pug",
    "marked",
    "highlight.js",
    "qs",
    "form-data",
    "got",
    "superagent",
    "http-proxy",
    "compression",
    "serve-static",
    "path-to-regexp",
    "core-js",
    "regenerator-runtime",
    "object-assign",
    "inherits",
    "readable-stream",
    "safe-buffer",
    "string_decoder",
    "util",
    "events",
    "buffer",
    "process",
    "stream",
    "openai",
    "langchain",
    "hono",
    "fastify",
    "koa",
    "nestjs",
    "electron",
    "zustand",
    "swr",
    "graphql",
    "apollo-server",
    "ethers",
    "web3",
    "sharp",
    "jimp",
    "canvas",
    "winston",
    "pino",
    "bunyan",
    "eslint-plugin-react"
  ],
  pypi: [
    "requests",
    "numpy",
    "pandas",
    "scipy",
    "matplotlib",
    "django",
    "flask",
    "fastapi",
    "pytest",
    "setuptools",
    "pip",
    "wheel",
    "six",
    "urllib3",
    "certifi",
    "idna",
    "charset-normalizer",
    "boto3",
    "botocore",
    "awscli",
    "pyyaml",
    "jinja2",
    "markupsafe",
    "click",
    "cryptography",
    "pillow",
    "sqlalchemy",
    "psycopg2",
    "pymysql",
    "redis",
    "celery",
    "tensorflow",
    "torch",
    "keras",
    "scikit-learn",
    "sklearn",
    "beautifulsoup4",
    "lxml",
    "selenium",
    "httpx",
    "aiohttp",
    "uvicorn",
    "gunicorn",
    "pydantic",
    "attrs",
    "typing-extensions",
    "packaging",
    "python-dateutil",
    "pytz",
    "tqdm",
    "rich",
    "black",
    "flake8",
    "mypy",
    "isort",
    "pylint",
    "tox",
    "coverage",
    "openai",
    "anthropic",
    "langchain",
    "transformers",
    "huggingface-hub",
    "tokenizers",
    "datasets",
    "opencv-python",
    "paramiko",
    "pyjwt",
    "bcrypt",
    "passlib",
    "werkzeug",
    "itsdangerous",
    "protobuf",
    "grpcio",
    "docker",
    "kubernetes",
    "google-api-python-client",
    "google-cloud-storage",
    "azure-storage-blob",
    "pymongo",
    "motor",
    "alembic",
    "sqlmodel",
    "poetry",
    "virtualenv",
    "colorama",
    "termcolor",
    "tabulate",
    "regex",
    "simplejson",
    "ujson",
    "orjson",
    "toml",
    "python-dotenv",
    "pexpect",
    "psutil",
    "pyopenssl",
    "oauthlib",
    "requests-oauthlib",
    "websockets",
    "starlette"
  ],
  crates: [
    "serde",
    "serde_json",
    "tokio",
    "rand",
    "clap",
    "regex",
    "log",
    "env_logger",
    "anyhow",
    "thiserror",
    "reqwest",
    "hyper",
    "futures",
    "chrono",
    "lazy_static",
    "once_cell",
    "bytes",
    "itertools",
    "syn",
    "quote",
    "proc-macro2",
    "libc",
    "cfg-if",
    "bitflags",
    "tracing",
    "tracing-subscriber",
    "axum",
    "actix-web",
    "rocket",
    "sqlx",
    "diesel",
    "uuid",
    "base64",
    "sha2",
    "hex",
    "rayon",
    "crossbeam",
    "parking_lot",
    "memchr",
    "byteorder",
    "smallvec",
    "tempfile",
    "walkdir",
    "url",
    "toml",
    "time",
    "num",
    "openssl",
    "rustls",
    "ring",
    "tonic",
    "prost",
    "clap_derive"
  ],
  go: [
    "github.com/gin-gonic/gin",
    "github.com/gorilla/mux",
    "github.com/stretchr/testify",
    "github.com/spf13/cobra",
    "github.com/spf13/viper",
    "github.com/sirupsen/logrus",
    "go.uber.org/zap",
    "github.com/pkg/errors",
    "github.com/go-sql-driver/mysql",
    "github.com/lib/pq",
    "github.com/jackc/pgx",
    "github.com/go-redis/redis",
    "github.com/golang-jwt/jwt",
    "github.com/google/uuid",
    "github.com/labstack/echo",
    "github.com/gofiber/fiber",
    "google.golang.org/grpc",
    "google.golang.org/protobuf",
    "golang.org/x/crypto",
    "golang.org/x/net",
    "golang.org/x/sys",
    "golang.org/x/text",
    "github.com/aws/aws-sdk-go",
    "github.com/prometheus/client_golang"
  ]
};

// src/core/extract-deps.ts
var NPM_RESERVED = /* @__PURE__ */ new Set([
  "name",
  "version",
  "description",
  "main",
  "module",
  "types",
  "type",
  "license",
  "author",
  "homepage",
  "repository",
  "bugs",
  "private",
  "packagemanager",
  "node",
  "npm",
  "yarn",
  "pnpm",
  "bin",
  "exports",
  "import",
  "require",
  "default",
  "browser",
  "unpkg",
  "jsdelivr",
  "style",
  "sass"
]);
var NPM_NAME = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/;
var NPM_SPEC = /^(?:[\^~<>=]*\s*\d|\*$|latest$|next$|workspace:|npm:|git\+|git:|github:|https?:|file:|link:|portal:)/;
var CARGO_RESERVED = /* @__PURE__ */ new Set([
  "name",
  "version",
  "edition",
  "authors",
  "description",
  "license",
  "repository",
  "homepage",
  "readme",
  "rust-version",
  "documentation",
  "publish",
  "resolver",
  "path",
  "features",
  "default",
  "optional"
]);
function extractDependencies(input2) {
  const out = [];
  for (const file of input2.files) {
    if (!file.patch) continue;
    const name = baseName(file.path).toLowerCase();
    const { added } = parsePatch(file.patch);
    for (const { line, text } of added) {
      const push = (ecosystem, dep) => out.push({ ecosystem, name: dep, file: file.path, line, text });
      if (name === "package.json") {
        const m = /^\s*"([^"]+)"\s*:\s*"([^"]*)"\s*,?\s*$/.exec(text);
        const key = m?.[1];
        const spec = m?.[2];
        if (key && spec !== void 0 && !NPM_RESERVED.has(key.toLowerCase()) && NPM_NAME.test(key) && NPM_SPEC.test(spec)) {
          push("npm", spec.startsWith("npm:") ? spec.slice(4).replace(/@[^@/]*$/, "") : key);
        }
      } else if (/^requirements[^/]*\.txt$/.test(name)) {
        const m = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*(?:[=<>~!]=?[^#]*)?(?:#.*)?$/.exec(
          text
        );
        if (m?.[1] && !text.trimStart().startsWith("-") && !text.trimStart().startsWith("#")) {
          push("pypi", m[1].toLowerCase().replace(/_/g, "-"));
        }
      } else if (name === "pyproject.toml") {
        const m = /^\s*"([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*(?:[=<>~!;@][^"]*)?"\s*,?\s*$/.exec(
          text
        );
        const poetry = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*=\s*(?:"[\^~<>=]*\d[^"]*"|\{[^}]*version)/.exec(text);
        const dep = m?.[1] ?? (poetry?.[1] && poetry[1].toLowerCase() !== "python" ? poetry[1] : void 0);
        if (dep) push("pypi", dep.toLowerCase().replace(/_/g, "-"));
      } else if (name === "cargo.toml") {
        const m = /^\s*([A-Za-z0-9_-]+)\s*=\s*(?:"[\^~<>=*]*\d[^"]*"|\{[^}]*(?:version|git)\b)/.exec(text);
        if (m?.[1] && !CARGO_RESERVED.has(m[1])) push("crates", m[1]);
      } else if (name === "go.mod") {
        const m = /^\s*(?:require\s+)?([A-Za-z0-9][\w.-]*\.[\w.-]+\/[\w./~-]+)\s+v\d/.exec(text);
        if (m?.[1]) push("go", m[1]);
      }
    }
  }
  return out;
}
function registryKey(ecosystem, name) {
  return `${ecosystem}:${name}`;
}

// src/core/checks/c04-deps.ts
function withinOneEdit(a, b) {
  if (a === b) return false;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  while (i < la && i < lb && a[i] === b[i]) i++;
  if (la === lb) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true;
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
  }
  return la > lb ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}
function typosquatOf(eco, name) {
  const list = POPULAR[eco];
  if (name.length < 4 || list.includes(name)) return void 0;
  return list.find((p) => p.length >= 4 && withinOneEdit(name, p));
}
var c04Deps = {
  id: "C4",
  requires: "patch",
  run(input2, ctx) {
    const seen = /* @__PURE__ */ new Set();
    const findings = [];
    for (const dep of extractDependencies(input2)) {
      const key = registryKey(dep.ecosystem, dep.name);
      if (seen.has(key)) continue;
      seen.add(key);
      const common = { file: dep.file, line: dep.line, evidence: dep.text };
      const reg = ctx.registry[key];
      if (reg?.exists === false) {
        findings.push(
          mk("C4", "critical", `Dependency "${dep.name}" does not exist on ${dep.ecosystem}`, {
            ...common,
            why: "AI tools sometimes invent package names. An attacker can register the name and ship malware to everyone who installs it.",
            verify: "Find the intended package. Do not install this name until you know where it comes from.",
            points: THRESHOLDS.depNonexistentPts
          })
        );
        continue;
      }
      const squat = typosquatOf(dep.ecosystem, dep.name);
      if (squat) {
        findings.push(
          mk("C4", "high", `"${dep.name}" is one character away from popular package "${squat}"`, {
            ...common,
            why: "Typosquatted packages imitate popular names to deliver malware.",
            verify: `Confirm the author meant "${dep.name}" and not "${squat}".`,
            points: THRESHOLDS.depTyposquatPts
          })
        );
        continue;
      }
      if (reg?.exists === true && reg.createdAt) {
        const ageDays = (ctx.now - Date.parse(reg.createdAt)) / 864e5;
        if (Number.isFinite(ageDays) && ageDays < THRESHOLDS.depNewPkgDays) {
          findings.push(
            mk(
              "C4",
              "high",
              `"${dep.name}" was first published ${Math.max(0, Math.floor(ageDays))} days ago`,
              {
                ...common,
                why: "Very new packages have no track record and are a common vector for supply-chain attacks.",
                verify: "Check the maintainer, repository and why a brand-new package is needed.",
                points: THRESHOLDS.depNewPkgPts
              }
            )
          );
          continue;
        }
      }
      if (reg?.exists === true && reg.weeklyDownloads !== void 0 && reg.weeklyDownloads < THRESHOLDS.depLowWeeklyDownloads) {
        findings.push(
          mk("C4", "medium", `"${dep.name}" has very few downloads (${reg.weeklyDownloads}/week)`, {
            ...common,
            why: "Rarely used packages get little scrutiny.",
            verify: "Check whether a more established alternative exists.",
            points: THRESHOLDS.depLowDownloadsPts
          })
        );
        continue;
      }
      if (!reg || reg.exists === "unknown") {
        findings.push(
          mk("C4", "info", `Could not verify "${dep.name}" on ${dep.ecosystem}`, {
            ...common,
            why: "The registry lookup failed or this ecosystem is not checked, so existence is unconfirmed.",
            verify: "Verify the package exists and is the intended one."
          })
        );
      }
    }
    return findings;
  }
};

// src/core/checks/c05-secrets.ts
var c05Secrets = {
  id: "C5",
  requires: "patch",
  run(input2) {
    const high = [];
    const generic = [];
    for (const file of input2.files) {
      const cls = classifyFile(file.path);
      for (const { line, text } of parsed(file).added) {
        let matched = false;
        for (const p of SECRET_PATTERNS) {
          p.re.lastIndex = 0;
          if (p.re.test(text)) {
            matched = true;
            high.push(
              mk("C5", "critical", `${p.label} committed`, {
                file: file.path,
                line,
                evidence: text,
                why: "Anything in a PR diff is exposed to everyone who can read the repo or its history; assume the credential is compromised.",
                verify: "Revoke and rotate the credential, then remove it from history. Load it from a secret manager instead."
              })
            );
            break;
          }
        }
        if (matched || cls.isTest || cls.isDoc || cls.isGenerated) continue;
        const re = new RegExp(GENERIC_SECRET_RE.source, GENERIC_SECRET_RE.flags);
        for (const m of text.matchAll(re)) {
          const value = m[1] ?? "";
          if (PLACEHOLDER_RE.test(value) || PLACEHOLDER_RE.test(text)) continue;
          if (shannonEntropy(value) < THRESHOLDS.secretEntropyMin) continue;
          generic.push(
            mk("C5", "medium", "Possible hard-coded secret", {
              file: file.path,
              line,
              evidence: text,
              why: "A high-entropy value assigned to a key/secret/token variable often is a real credential.",
              verify: "If it is real, rotate it and move it to a secret manager."
            })
          );
          break;
        }
      }
    }
    if (high.length > 0)
      return [
        ...pointsOnFirst(high, THRESHOLDS.secretHighPts),
        ...generic.map((f) => ({ ...f, points: 0 }))
      ];
    return pointsOnFirst(generic, THRESHOLDS.secretGenericPts);
  }
};

// src/core/checks/c06-sensitive.ts
var WHY = {
  auth: "Authentication/authorization code: mistakes here become security incidents.",
  crypto: "Cryptographic code is easy to get subtly wrong.",
  payments: "Payment and billing logic has direct financial impact.",
  migrations: "Database migrations are hard to roll back and can lose data.",
  infra: "Infrastructure-as-code changes affect production environments.",
  ci: "CI/CD config can run code with repository secrets.",
  docker: "Container build/runtime changes alter what ships to production.",
  env: "Environment files may carry real credentials."
};
var c06Sensitive = {
  id: "C6",
  requires: "meta",
  run(input2) {
    const byCat = /* @__PURE__ */ new Map();
    for (const f of input2.files) {
      for (const c of classifyFile(f.path).sensitive) {
        byCat.set(c, [...byCat.get(c) ?? [], f.path]);
      }
    }
    const findings = [...byCat].map(
      ([cat, files]) => mk(
        "C6",
        cat === "env" || cat === "auth" || cat === "crypto" ? "medium" : "low",
        `Sensitive area touched: ${cat}`,
        {
          file: files[0],
          evidence: files.slice(0, 3).join(", ") + (files.length > 3 ? ` (+${files.length - 3} more)` : ""),
          why: WHY[cat],
          verify: `Have someone who owns ${cat} review ${files.length === 1 ? "this file" : "these files"} carefully.`
        }
      )
    );
    if (findings.length === 0) return [];
    const points = Math.min(findings.length * THRESHOLDS.sensitivePerCategoryPts, 10);
    return pointsOnFirst(findings, points);
  }
};

// src/core/checks/c07-ci.ts
var CURL_PIPE = /\b(?:curl|wget)\b[^|\n]*\|\s*(?:sudo\s+)?(?:ba|z)?sh\b/;
var PERMS = /(?:permissions\s*:\s*write-all|(?:contents|packages|id-token|actions|pull-requests)\s*:\s*write)/;
var USES = /^\s*-?\s*uses\s*:\s*([\w.-]+)\/([\w./-]+)@([^\s#]+)/;
var SHA = /^[0-9a-f]{40}$/i;
var FIRST_PARTY = /* @__PURE__ */ new Set(["actions", "github"]);
var c07Ci = {
  id: "C7",
  requires: "patch",
  run(input2) {
    const findings = [];
    let pts = 0;
    const add = (p) => {
      pts += p;
    };
    for (const file of input2.files) {
      const cls = classifyFile(file.path);
      const isWorkflow = /(^|\/)\.github\/workflows\//.test(file.path);
      const isScript = cls.isCiConfig || /(^|\/)dockerfile/i.test(file.path) || /\.sh$/.test(file.path);
      if (!isScript) continue;
      const { added } = parsed(file);
      let touchedFlagged = false;
      for (const { line, text } of added) {
        const base = { file: file.path, line, evidence: text };
        if (isWorkflow && /\bpull_request_target\b/.test(text)) {
          touchedFlagged = true;
          add(THRESHOLDS.ciPullRequestTargetPts);
          findings.push(
            mk("C7", "high", "Workflow uses pull_request_target", {
              ...base,
              why: "pull_request_target runs with write permissions and secrets; combined with checking out PR code it enables repo takeover.",
              verify: "Ensure untrusted PR code is never checked out or executed in this workflow."
            })
          );
        }
        if (CURL_PIPE.test(text)) {
          touchedFlagged = true;
          add(THRESHOLDS.ciCurlPipePts);
          findings.push(
            mk("C7", "high", "Downloads and executes a script (curl | sh)", {
              ...base,
              why: "Piping a remote script to a shell runs whatever the server returns at that moment.",
              verify: "Pin and checksum the script, or use a vetted package instead."
            })
          );
        }
        if (isWorkflow && PERMS.test(text)) {
          touchedFlagged = true;
          add(THRESHOLDS.ciPermissionsPts);
          findings.push(
            mk("C7", "medium", "Workflow permissions broadened", {
              ...base,
              why: "Write permissions on the workflow token widen the blast radius of a compromised step.",
              verify: "Grant only the minimum permissions each job needs."
            })
          );
        }
        const u = isWorkflow ? USES.exec(text) : null;
        if (u?.[1] && u[3] && !FIRST_PARTY.has(u[1].toLowerCase()) && !SHA.test(u[3]) && !u[1].startsWith(".")) {
          touchedFlagged = true;
          add(THRESHOLDS.ciUnpinnedPts);
          findings.push(
            mk("C7", "low", `Third-party action not pinned to a commit: ${u[1]}/${u[2]}@${u[3]}`, {
              ...base,
              why: "Tags and branches can be moved; a compromised action runs with your secrets.",
              verify: "Pin to a full commit SHA."
            })
          );
        }
      }
      if (isWorkflow && !touchedFlagged) {
        add(THRESHOLDS.ciTouchedPts);
        findings.push(
          mk("C7", "info", "CI workflow modified", {
            file: file.path,
            evidence: file.path,
            why: "Workflow changes execute with repository privileges.",
            verify: "Read the workflow diff in full."
          })
        );
      }
    }
    if (findings.length === 0) return [];
    return pointsOnFirst(findings, Math.min(pts, 15));
  }
};

// src/core/checks/c08-patterns.ts
var PATTERNS = [
  {
    cls: "dynamic-exec",
    re: /(?<![\w.])eval\s*\(|\bnew Function\s*\(|(?<![\w.])exec\s*\(\s*(?:f?["'`]|\w+\s*\+)/,
    title: "Dynamic code execution",
    why: "eval/exec on dynamic input is a code-injection risk.",
    verify: "Confirm the input is trusted, or replace with a safe parser.",
    severity: "high"
  },
  {
    cls: "shell",
    re: /shell\s*=\s*True|\bos\.system\s*\(|\bchild_process\b.*\bexec(?:Sync)?\s*\(/,
    title: "Shell command execution",
    why: "Shell invocation with interpolated input leads to command injection.",
    verify: "Use argument arrays without a shell; validate inputs.",
    severity: "high"
  },
  {
    cls: "tls-off",
    re: /verify\s*=\s*False|rejectUnauthorized\s*:\s*false|InsecureSkipVerify\s*:\s*true|NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*["']?0/,
    title: "TLS verification disabled",
    why: "Disabling certificate checks enables man-in-the-middle attacks.",
    verify: "Remove the override or scope it strictly to local development.",
    severity: "high"
  },
  {
    cls: "sql-concat",
    re: /\b(?:SELECT|INSERT|UPDATE|DELETE)\b[^;\n]{0,200}(?:["'`]\s*\+|\+\s*["'`]|\$\{|%s|\{\w+\})/i,
    title: "SQL built by string concatenation",
    why: "Concatenated SQL is the classic injection vector.",
    verify: "Use parameterized queries.",
    severity: "high"
  },
  {
    cls: "xss",
    re: /\.innerHTML\s*=|\bdangerouslySetInnerHTML\b|\bdocument\.write\s*\(/,
    title: "Raw HTML injection sink",
    why: "Assigning untrusted strings to HTML sinks causes XSS.",
    verify: "Use textContent or sanitize with an allow-list sanitizer.",
    severity: "medium"
  },
  {
    cls: "deserialize",
    re: /\bpickle\.loads?\s*\(|\byaml\.load\s*\((?![^)]*Safe)/,
    title: "Unsafe deserialization",
    why: "Deserializing untrusted data can execute code.",
    verify: "Use a safe loader or a data-only format.",
    severity: "high"
  }
];
var LINT_RE = /eslint-disable|#\s*noqa|@ts-ignore|@ts-nocheck|#\s*type:\s*ignore|\/\/\s*nolint|#\s*pylint:\s*disable|#\s*pragma:\s*no cover/;
var c08Patterns = {
  id: "C8",
  requires: "patch",
  run(input2) {
    const findings = [];
    const classesHit = /* @__PURE__ */ new Set();
    const lintHits = [];
    for (const file of input2.files) {
      const cls = classifyFile(file.path);
      if (cls.isTest || cls.isDoc || cls.isGenerated) continue;
      for (const { line, text } of parsed(file).added) {
        const trimmed = text.trimStart();
        if (trimmed.startsWith("//") || trimmed.startsWith("#") || trimmed.startsWith("*")) {
          if (LINT_RE.test(text)) lintHits.push(lintFinding(file.path, line, text));
          continue;
        }
        for (const p of PATTERNS) {
          if (p.re.test(text)) {
            classesHit.add(p.cls);
            findings.push(
              mk("C8", p.severity, p.title, {
                file: file.path,
                line,
                evidence: text,
                why: p.why,
                verify: p.verify
              })
            );
            break;
          }
        }
        if (LINT_RE.test(text)) lintHits.push(lintFinding(file.path, line, text));
      }
    }
    if (lintHits.length >= THRESHOLDS.lintDisableBurst) {
      classesHit.add("lint-disable");
      findings.push(...lintHits.slice(0, 5));
    }
    if (findings.length === 0) return [];
    return pointsOnFirst(findings, Math.min(classesHit.size * THRESHOLDS.dangerousPerClassPts, 10));
  }
};
function lintFinding(file, line, text) {
  return mk("C8", "low", "Lint/type check suppressed", {
    file,
    line,
    evidence: text,
    why: "A burst of suppressions can hide real problems instead of fixing them.",
    verify: "Check each suppression is justified."
  });
}

// src/core/checks/c09-lockfile.ts
var PAIRS = [
  {
    manifest: "package.json",
    locks: ["package-lock.json", "yarn.lock", "pnpm-lock.yaml", "bun.lockb", "bun.lock"]
  },
  { manifest: "go.mod", locks: ["go.sum"] },
  { manifest: "gemfile", locks: ["gemfile.lock"] },
  { manifest: "composer.json", locks: ["composer.lock"] }
];
var c09Lockfile = {
  id: "C9",
  requires: "meta",
  run(input2) {
    const names = /* @__PURE__ */ new Map();
    for (const f of input2.files) {
      const d = dirName(f.path);
      names.set(d, (names.get(d) ?? /* @__PURE__ */ new Set()).add(baseName(f.path).toLowerCase()));
    }
    const depDirs = new Set(extractDependencies(input2).map((d) => dirName(d.file)));
    const patches = hasPatches(input2);
    const findings = [];
    for (const [dir, set] of names) {
      for (const pair of PAIRS) {
        const manifestChanged = set.has(pair.manifest);
        const lockChanged = pair.locks.some((l) => set.has(l));
        const path = (n) => dir ? `${dir}/${n}` : n;
        if (manifestChanged && !lockChanged && (!patches || depDirs.has(dir))) {
          findings.push(
            mk("C9", "low", `${path(pair.manifest)} changed without a lockfile update`, {
              file: path(pair.manifest),
              evidence: "no matching lockfile in this PR",
              why: "Dependency changes without a lockfile make installs non-reproducible and unreviewable.",
              verify: "Regenerate and commit the lockfile (if the project uses one).",
              points: THRESHOLDS.lockfileMismatchPts
            })
          );
        } else if (lockChanged && !manifestChanged) {
          const lock = pair.locks.find((l) => set.has(l)) ?? pair.locks[0] ?? "";
          findings.push(
            mk("C9", "low", `${path(lock)} changed without ${pair.manifest}`, {
              file: path(lock),
              evidence: "lockfile-only change",
              why: "Lockfile-only edits can slip in different dependency versions than the manifest declares.",
              verify: "Check the resolved versions in the lockfile diff.",
              points: THRESHOLDS.lockfileOnlyPts
            })
          );
        }
      }
    }
    if (findings.length === 0) return [];
    let sum = 0;
    return findings.map((f) => {
      const p = Math.min(f.points, 5 - sum);
      sum += p;
      return { ...f, points: p };
    });
  }
};

// src/core/checks/c11-hygiene.ts
var ISSUE_LINK = /(?:#\d+|(?:fix(?:es|ed)?|close[sd]?|resolve[sd]?)\s+\S+|github\.com\/[^\s/]+\/[^\s/]+\/issues\/\d+|\b[A-Z][A-Z0-9]+-\d+\b)/i;
var c11Hygiene = {
  id: "C11",
  requires: "meta",
  run(input2) {
    if (isDepBot(input2)) return [];
    const findings = [];
    const body = input2.body.trim();
    if (body.length < THRESHOLDS.hygieneBodyMinChars) {
      findings.push(
        mk("C11", "low", "Empty or very short description", {
          evidence: body.length === 0 ? "(empty)" : body,
          why: "Without context, reviewers must reverse-engineer intent from the diff.",
          verify: "Ask for what/why and how it was tested.",
          points: THRESHOLDS.hygieneNoBodyPts
        })
      );
    }
    if (!ISSUE_LINK.test(`${body}
${input2.meta.title}`)) {
      findings.push(
        mk("C11", "info", "No linked issue", {
          evidence: "no issue reference found in title or description",
          why: "A linked issue shows the change was requested and gives reviewers the acceptance criteria.",
          verify: "Check the change matches an agreed need.",
          points: THRESHOLDS.hygieneNoIssuePts
        })
      );
    }
    const loc = effectiveLoc(input2);
    if ((input2.commitCount ?? input2.commits.length) === 1 && loc > THRESHOLDS.hygieneGiantCommitLoc) {
      findings.push(
        mk("C11", "low", `Single commit with ${loc} changed lines`, {
          evidence: "1 commit",
          why: "A giant single commit cannot be reviewed commit-by-commit.",
          verify: "Ask for logical commits or a split PR.",
          points: THRESHOLDS.hygieneGiantCommitPts
        })
      );
    }
    const kinds = /* @__PURE__ */ new Set();
    for (const f of input2.files) {
      const c = classifyFile(f.path);
      if (c.isManifest) kinds.add("dependencies");
      if (c.isCiConfig) kinds.add("ci");
      if (c.sensitive.includes("infra") || c.sensitive.includes("docker")) kinds.add("infra");
      if (c.sensitive.includes("migrations")) kinds.add("migrations");
      if (c.isSource) kinds.add("source");
    }
    if (kinds.size >= 4) {
      findings.push(
        mk("C11", "low", `Mixed concerns in one PR: ${[...kinds].join(", ")}`, {
          evidence: [...kinds].join(", "),
          why: "Bundling unrelated changes makes review and rollback harder.",
          verify: "Consider splitting dependency, infra and application changes.",
          points: THRESHOLDS.hygieneMixedPts
        })
      );
    }
    let sum = 0;
    return findings.map((f) => {
      const p = Math.min(f.points, 5 - sum);
      sum += p;
      return { ...f, points: p };
    });
  }
};

// src/core/checks/index.ts
var CHECKS = [
  c01Size,
  c02Tests,
  c03Weakening,
  c04Deps,
  c05Secrets,
  c06Sensitive,
  c07Ci,
  c08Patterns,
  c09Lockfile,
  c10Ai,
  c11Hygiene,
  c12Noise
];

// src/core/rank-files.ts
function rankFiles(input2, findings) {
  const noTests = !input2.files.some((f) => classifyFile(f.path).isTest);
  const moves = detectMoves(input2);
  const ranked = [];
  for (const f of input2.files) {
    const cls = classifyFile(f.path);
    if (cls.isGenerated) continue;
    const reasons = [];
    if (isPureRename(f)) {
      ranked.push({
        path: f.path,
        risk: THRESHOLDS.pureRenameRisk,
        reasons: ["renamed, no content change"],
        additions: 0,
        deletions: 0
      });
      continue;
    }
    const changed = discountedChange(f, moves);
    let risk = Math.min(10, changed / 50);
    if (risk >= 2) reasons.push(`${f.additions + f.deletions} changed lines`);
    const moved = (moves.movedAdds.get(f.path) ?? 0) + (moves.movedDels.get(f.path) ?? 0);
    if (moved >= 10 && moved * 2 >= f.additions + f.deletions)
      reasons.push(`${moved} moved lines (discounted)`);
    for (const c of cls.sensitive) {
      risk += 3;
      reasons.push(`sensitive: ${c}`);
    }
    if (cls.isSource && noTests) {
      risk += 2;
      reasons.push("source changed, no tests in PR");
    }
    if (cls.isManifest) {
      risk += 2;
      reasons.push("dependency manifest");
    }
    for (const fi of findings.filter((x) => x.file === f.path)) {
      const p = FILE_RISK_SEVERITY_PTS[fi.severity];
      if (p > 0) {
        risk += p;
        reasons.push(fi.title);
      }
    }
    if (cls.isTest && !cls.isSource && reasons.length === 0) risk *= 0.5;
    ranked.push({
      path: f.path,
      risk: Math.round(risk * 10) / 10,
      reasons: [...new Set(reasons)].slice(0, 4),
      additions: f.additions,
      deletions: f.deletions
    });
  }
  ranked.sort((a, b) => b.risk - a.risk || a.path.localeCompare(b.path));
  const total = ranked.reduce((n, r) => n + r.risk, 0);
  const top3 = ranked.slice(0, 3).reduce((n, r) => n + r.risk, 0);
  return {
    files: ranked.slice(0, Math.max(THRESHOLDS.rankTop, 0)),
    top3Share: ranked.length >= THRESHOLDS.top3ShareMinFiles && total > 0 ? Math.round(top3 / total * 1e3) / 1e3 : null
  };
}

// src/core/score.ts
var LABELS = {
  C1: "Size & spread",
  C2: "Test coverage",
  C3: "Test weakening",
  C4: "Dependencies",
  C5: "Secrets",
  C6: "Sensitive paths",
  C7: "CI / supply chain",
  C8: "Dangerous patterns",
  C9: "Lockfiles",
  C10: "AI signals",
  C11: "PR hygiene",
  C12: "Generated noise"
};
function bandFor(score) {
  let band = "Low";
  for (const b of BANDS) if (score >= b.min) band = b.name;
  return band;
}
function computeScore(findings) {
  const breakdown = Object.keys(WEIGHTS).map((id) => {
    const raw = findings.filter((f) => f.checkId === id).reduce((n, f) => n + f.points, 0);
    const max = WEIGHTS[id];
    return {
      checkId: id,
      label: LABELS[id],
      points: Math.round(Math.min(raw, max) * 10) / 10,
      max
    };
  });
  let score = Math.min(100, Math.round(breakdown.reduce((n, b) => n + b.points, 0)));
  const hasCritical = findings.some((f) => f.severity === "critical");
  const criticalFloorApplied = hasCritical && score < CRITICAL_FLOOR_SCORE;
  if (criticalFloorApplied) score = CRITICAL_FLOOR_SCORE;
  return { score, band: bandFor(score), breakdown, criticalFloorApplied };
}

// src/core/analyze.ts
var SEVERITY_ORDER = ["critical", "high", "medium", "low", "info"];
function analyzePr(input2, ctx) {
  const findings = CHECKS.flatMap((c) => c.run(input2, ctx));
  findings.sort(
    (a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) || a.checkId.localeCompare(b.checkId, "en", { numeric: true })
  );
  const { score, band, breakdown, criticalFloorApplied } = computeScore(findings);
  const ranking = rankFiles(input2, findings);
  const partial = Boolean(input2.partial);
  const moves = detectMoves(input2);
  return {
    engineVersion: ENGINE_VERSION,
    score,
    band,
    criticalFloorApplied,
    breakdown,
    findings,
    fileRanking: ranking.files,
    top3RiskShare: ranking.top3Share,
    noiseFiles: noiseFiles(input2.files.map((f) => f.path)),
    checklist: buildChecklist(findings, partial),
    aiSignals: detectAiSignals(input2),
    depBot: isDepBot(input2),
    partial,
    stats: {
      files: input2.files.length,
      additions: input2.files.reduce((n, f) => n + f.additions, 0),
      deletions: input2.files.reduce((n, f) => n + f.deletions, 0),
      effectiveLoc: effectiveLoc(input2),
      pureRenames: moves.pureRenames.size,
      movedLines: moves.totalMoved
    },
    checksFired: [
      ...new Set(findings.filter((f) => f.points > 0).map((f) => f.checkId))
    ]
  };
}

// src/core/render-markdown.ts
var ICON = {
  critical: "\u{1F7E5}",
  high: "\u{1F7E7}",
  medium: "\u{1F7E8}",
  low: "\u{1F7E6}",
  info: "\u2B1C"
};
function renderMarkdown(report, meta) {
  const l = [];
  const head = meta ? ` for ${meta.owner}/${meta.repo}#${meta.number}` : "";
  l.push(`## PR Risk Gate${head}`, "");
  l.push(
    `**Risk: ${report.score}/100 (${report.band})**${report.criticalFloorApplied ? " \u2014 raised by a critical finding" : ""}`,
    ""
  );
  if (report.partial) l.push("> Large PR: only part of the file list was analyzed.", "");
  const { pureRenames = 0, movedLines = 0 } = report.stats;
  if (pureRenames > 0 || movedLines > 0)
    l.push(
      `> Size is discounted for ${pureRenames} pure rename${pureRenames === 1 ? "" : "s"} and ${movedLines} moved line${movedLines === 1 ? "" : "s"}. Secret and pattern checks still scan every added line.`,
      ""
    );
  l.push("| Check | Points |", "|---|---|");
  for (const b of report.breakdown.filter((x) => x.max > 0))
    l.push(`| ${b.checkId} ${b.label} | ${b.points}/${b.max} |`);
  l.push("", "### Review first");
  for (const [i, f] of report.fileRanking.slice(0, 5).entries()) {
    l.push(`${i + 1}. \`${f.path}\` \u2014 ${f.reasons.join("; ") || "size"}`);
  }
  l.push("", "### Findings");
  if (report.findings.length === 0) l.push("_No findings._");
  for (const f of report.findings) {
    const loc = f.file ? ` (\`${f.file}${f.line ? `:${f.line}` : ""}\`)` : "";
    l.push(`- ${ICON[f.severity] ?? ""} **${f.title}**${loc}`);
    if (f.evidence) l.push(`  - Evidence: \`${f.evidence.replace(/`/g, "'")}\``);
    l.push(`  - Verify: ${f.whatToVerify}`);
  }
  l.push("", "### Reviewer checklist");
  for (const c of report.checklist) l.push(`- [ ] ${c.text}`);
  l.push("", `_Deterministic checks, engine ${report.engineVersion}. No AI judged this PR._`);
  return `${l.join("\n")}
`;
}

// src/server/errors.ts
var STATUS = {
  INVALID_URL: 400,
  NOT_A_PR: 400,
  NOT_A_REPO: 400,
  NOT_FOUND_OR_PRIVATE: 404,
  REPORT_NOT_FOUND: 404,
  RATE_LIMITED: 429,
  TOO_MANY_SCANS: 429,
  GITHUB_RATE_LIMITED: 503,
  SCAN_BUDGET_LOW: 503,
  UPSTREAM_ERROR: 502,
  INVALID_EVENTS: 400,
  INVALID_CURSOR: 400
};
var ApiError = class extends Error {
  constructor(code, message, retryAfter) {
    super(message);
    this.code = code;
    this.retryAfter = retryAfter;
    this.name = "ApiError";
    this.status = STATUS[code];
  }
  code;
  retryAfter;
  status;
  toBody() {
    return { error: { code: this.code, message: this.message, retry_after: this.retryAfter } };
  }
};

// src/server/integrations/github.ts
var API = "https://api.github.com";
var MAX_CACHE_BYTES = 9e5;
var cacheable = (path) => !/\/(files|comments|reviews)(\?|$)/.test(path);
var obj = (v) => v && typeof v === "object" ? v : {};
var str = (v, d = "") => typeof v === "string" ? v : d;
var num = (v, d = 0) => typeof v === "number" && Number.isFinite(v) ? v : d;
function createGithubClient(opts) {
  const doFetch = opts.fetchImpl ?? fetch;
  const maxFiles = opts.maxFiles ?? 300;
  const timeoutMs = opts.timeoutMs ?? 8e3;
  async function request(path) {
    const cacheKey = `gh:${path}`;
    const useCache = cacheable(path);
    const cached = useCache ? await opts.store.getCache(cacheKey).catch(() => void 0) : void 0;
    const headers = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "bahu-pala"
    };
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    if (cached?.etag) headers["If-None-Match"] = cached.etag;
    let res;
    try {
      res = await doFetch(`${API}${path}`, { headers, signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      throw new ApiError("UPSTREAM_ERROR", "GitHub did not respond in time. Try again shortly.");
    }
    const remaining = Number(res.headers.get("x-ratelimit-remaining"));
    if (Number.isFinite(remaining) && res.headers.get("x-ratelimit-remaining") !== null) {
      opts.onRateLimit?.(remaining);
    }
    if (res.status === 304 && cached) return cached.body;
    if (res.ok) {
      const body = await res.json();
      const etag = res.headers.get("etag") ?? void 0;
      if (etag && useCache) {
        const size = JSON.stringify(body).length;
        if (size <= MAX_CACHE_BYTES)
          await opts.store.putCache(cacheKey, { etag, body }).catch(() => {
          });
      }
      return body;
    }
    if (res.status === 404 || res.status === 451 || res.status === 410) {
      throw new ApiError(
        "NOT_FOUND_OR_PRIVATE",
        "Pull request not found, or the repository is private. Only public repositories are supported."
      );
    }
    if (res.status === 403 || res.status === 429) {
      const message = str(obj(await res.json().catch(() => ({}))).message).toLowerCase();
      const limited = remaining === 0 || res.headers.has("retry-after") || message.includes("rate limit");
      if (limited) {
        const reset = Number(res.headers.get("x-ratelimit-reset"));
        const retryAfter = Number(res.headers.get("retry-after")) || (Number.isFinite(reset) && reset > 0 ? Math.max(1, Math.ceil(reset - Date.now() / 1e3)) : 60);
        throw new ApiError(
          "GITHUB_RATE_LIMITED",
          "GitHub rate limit reached. Try again later.",
          Math.min(retryAfter, 3600)
        );
      }
      throw new ApiError(
        "NOT_FOUND_OR_PRIVATE",
        "GitHub denied access to this pull request. Only public repositories are supported."
      );
    }
    throw new ApiError("UPSTREAM_ERROR", "GitHub returned an unexpected response.");
  }
  const base = (r) => `/repos/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.repo)}/pulls/${r.number}`;
  return {
    async getPull(ref) {
      const p = obj(await request(base(ref)));
      const head = obj(p.head);
      const user = obj(p.user);
      return {
        meta: {
          owner: ref.owner,
          repo: ref.repo,
          number: ref.number,
          title: str(p.title),
          authorLogin: str(user.login),
          authorType: str(user.type, "User"),
          headRef: str(head.ref),
          baseRef: str(obj(p.base).ref),
          headSha: str(head.sha),
          draft: Boolean(p.draft)
        },
        body: str(p.body),
        changedFiles: num(p.changed_files),
        commentCount: num(p.comments) + num(p.review_comments)
      };
    },
    async getFiles(ref, changedFiles) {
      const files = [];
      const pages = Math.ceil(maxFiles / 100);
      for (let page = 1; page <= pages; page++) {
        const batch = await request(`${base(ref)}/files?per_page=100&page=${page}`);
        if (!Array.isArray(batch)) break;
        for (const raw of batch) {
          const f = obj(raw);
          files.push({
            path: str(f.filename),
            status: str(f.status, "modified"),
            additions: num(f.additions),
            deletions: num(f.deletions),
            patch: typeof f.patch === "string" ? f.patch : void 0
          });
        }
        if (batch.length < 100) break;
      }
      return {
        files: files.slice(0, maxFiles),
        partial: Math.max(changedFiles, files.length) > maxFiles
      };
    },
    async getComments(ref) {
      let calls = 0;
      const all = async (path) => {
        const out = [];
        for (let page = 1; page <= COMPARE.maxCommentPages; page++) {
          const batch = await request(
            `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`
          );
          calls++;
          if (!Array.isArray(batch)) break;
          out.push(...batch.map(obj));
          if (batch.length < 100) break;
        }
        return out;
      };
      const repoBase = `/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}`;
      const [reviews, inline, issue] = await Promise.all([
        all(`${base(ref)}/reviews`),
        all(`${base(ref)}/comments`),
        all(`${repoBase}/issues/${ref.number}/comments`)
      ]);
      const who = (x) => ({
        userLogin: str(obj(x.user).login, "ghost"),
        userType: str(obj(x.user).type, "User")
      });
      const lineOrNull = (v) => typeof v === "number" ? v : null;
      return {
        calls,
        bundle: {
          reviews: reviews.map((x) => ({
            id: num(x.id),
            ...who(x),
            authorAssociation: str(x.author_association),
            state: str(x.state),
            body: str(x.body),
            commitId: str(x.commit_id) || void 0
          })),
          inline: inline.map((x) => ({
            id: num(x.id),
            ...who(x),
            authorAssociation: str(x.author_association),
            path: str(x.path),
            line: lineOrNull(x.line),
            originalLine: lineOrNull(x.original_line),
            position: lineOrNull(x.position),
            commitId: str(x.commit_id) || void 0,
            inReplyToId: typeof x.in_reply_to_id === "number" ? x.in_reply_to_id : null,
            htmlUrl: str(x.html_url),
            body: str(x.body)
          })),
          issue: issue.map((x) => ({
            id: num(x.id),
            ...who(x),
            authorAssociation: str(x.author_association),
            htmlUrl: str(x.html_url),
            body: str(x.body)
          }))
        }
      };
    },
    async getCommits(ref) {
      const list = await request(`${base(ref)}/commits?per_page=100`);
      if (!Array.isArray(list)) return [];
      return list.map((raw) => {
        const c = obj(raw);
        return {
          message: str(obj(c.commit).message),
          authorLogin: str(obj(c.author).login) || void 0
        };
      });
    }
  };
}

// src/server/integrations/registries.ts
var NAME_RE = {
  npm: /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/,
  pypi: /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/,
  crates: /^[A-Za-z][\w-]*$/,
  go: /^[A-Za-z0-9][\w.-]*\.[\w.-]+\/[\w./~-]*$/
};
var UNKNOWN = { exists: "unknown" };
var DAY_MS = 864e5;
var obj2 = (v) => v && typeof v === "object" ? v : {};
function createRegistryClient(opts) {
  const doFetch = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 1500;
  const maxLookups = opts.maxLookups ?? 40;
  async function get(url, accept = "application/json") {
    const res = await doFetch(url, {
      headers: { Accept: accept, "User-Agent": "bahu-pala" },
      signal: AbortSignal.timeout(timeoutMs)
    });
    return res;
  }
  async function npm(name) {
    const enc = name.replace("/", "%2f");
    const res = await get(
      `https://registry.npmjs.org/${enc}`,
      "application/vnd.npm.install-v1+json"
    );
    if (res.status === 404) return { exists: false };
    if (!res.ok) return UNKNOWN;
    const doc = obj2(await res.json());
    if (Object.keys(obj2(doc.versions)).length > 5) return { exists: true };
    const [full, dl] = await Promise.all([
      get(`https://registry.npmjs.org/${enc}`).then((r) => r.ok ? r.json() : null).catch(() => null),
      get(`https://api.npmjs.org/downloads/point/last-week/${enc}`).then((r) => r.ok ? r.json() : null).catch(() => null)
    ]);
    const created = obj2(obj2(full).time).created;
    const downloads = obj2(dl).downloads;
    return {
      exists: true,
      createdAt: typeof created === "string" ? created : void 0,
      weeklyDownloads: typeof downloads === "number" ? downloads : void 0
    };
  }
  async function pypi(name) {
    const res = await get(`https://pypi.org/pypi/${name}/json`);
    if (res.status === 404) return { exists: false };
    if (!res.ok) return UNKNOWN;
    const releases = obj2(obj2(await res.json()).releases);
    let earliest;
    for (const files of Object.values(releases)) {
      if (!Array.isArray(files)) continue;
      for (const f of files) {
        const t = obj2(f).upload_time_iso_8601;
        if (typeof t === "string" && (!earliest || t < earliest)) earliest = t;
      }
    }
    return { exists: true, createdAt: earliest };
  }
  async function crates(name) {
    const res = await get(`https://crates.io/api/v1/crates/${name}`);
    if (res.status === 404) return { exists: false };
    if (!res.ok) return UNKNOWN;
    const c = obj2(obj2(await res.json()).crate);
    const recent = c.recent_downloads;
    return {
      exists: true,
      createdAt: typeof c.created_at === "string" ? c.created_at : void 0,
      weeklyDownloads: typeof recent === "number" ? Math.round(recent / 13) : void 0
    };
  }
  async function goProxy(name) {
    const esc = name.replace(/[A-Z]/g, (m) => `!${m.toLowerCase()}`);
    const res = await get(`https://proxy.golang.org/${esc}/@latest`);
    if (res.status === 404 || res.status === 410) return { exists: false };
    return res.ok ? { exists: true } : UNKNOWN;
  }
  const impl = {
    npm,
    pypi,
    crates,
    go: goProxy
  };
  async function one(eco, name) {
    if (!NAME_RE[eco].test(name) || name.includes("..") || name.length > 214) return UNKNOWN;
    const key = `reg:${registryKey(eco, name)}`;
    const hit = await opts.store.getCache(key).catch(() => void 0);
    const now = (opts.now ?? Date.now)();
    if (hit && now - hit.fetchedAt < DAY_MS) return hit.body;
    try {
      const result = await impl[eco](name);
      if (result.exists !== "unknown")
        await opts.store.putCache(key, { body: result }, DAY_MS).catch(() => {
        });
      return result;
    } catch {
      return UNKNOWN;
    }
  }
  return {
    async lookup(deps) {
      const unique = /* @__PURE__ */ new Map();
      for (const d of deps) unique.set(registryKey(d.ecosystem, d.name), d);
      const entries = [...unique.entries()];
      const out = {};
      await Promise.all(
        entries.map(async ([key, d], i) => {
          out[key] = i < maxLookups ? await one(d.ecosystem, d.name) : UNKNOWN;
        })
      );
      return out;
    }
  };
}

// src/server/store/memory.ts
var MemoryStore = class {
  /** `now` is injectable so tests with a fixed clock never drift against real time (TTL checks use it). */
  constructor(now = Date.now) {
    this.now = now;
  }
  now;
  reports = /* @__PURE__ */ new Map();
  scans = /* @__PURE__ */ new Map();
  scanKeys = /* @__PURE__ */ new Map();
  reportKeys = /* @__PURE__ */ new Map();
  cache = /* @__PURE__ */ new Map();
  flags = {};
  admins = /* @__PURE__ */ new Map();
  auditLog = [];
  async getReport(id) {
    return this.reports.get(id);
  }
  async putReport(id, report) {
    this.reports.set(id, report);
  }
  async mergeReport(id, patch) {
    const cur = this.reports.get(id);
    if (cur && typeof cur === "object") this.reports.set(id, { ...cur, ...patch });
  }
  llmUsage = /* @__PURE__ */ new Map();
  async getLlmUsage(day) {
    return {
      calls: 0,
      in_tokens: 0,
      out_tokens: 0,
      cost_micro_usd: 0,
      failures: 0,
      fallbacks: 0,
      ...this.llmUsage.get(day)
    };
  }
  async addLlmUsage(day, delta) {
    const cur = await this.getLlmUsage(day);
    for (const k of Object.keys(delta)) cur[k] += delta[k] ?? 0;
    this.llmUsage.set(day, cur);
  }
  llmCache = /* @__PURE__ */ new Map();
  async getLlmCache(key) {
    const hit = this.llmCache.get(key);
    return hit && hit.expireAt > this.now() ? hit : void 0;
  }
  async putLlmCache(key, value, ttlMs) {
    this.llmCache.set(key, { ...value, expireAt: this.now() + ttlMs });
  }
  statsDocs = /* @__PURE__ */ new Map();
  async getStatsDoc(id) {
    return this.statsDocs.get(id);
  }
  async putStatsDoc(id, data) {
    this.statsDocs.set(id, structuredClone(data));
  }
  botOverrides = {};
  async getBotOverrides() {
    return { ...this.botOverrides };
  }
  async setBotOverride(login, value) {
    this.botOverrides[login.toLowerCase()] = value;
  }
  labels = /* @__PURE__ */ new Map();
  async putLabel(label) {
    this.labels.set(`${label.item_id}__${label.label_type}`, label);
  }
  async listLabels(limit = 5e3) {
    return [...this.labels.values()].slice(0, limit);
  }
  async getReportId(key) {
    return this.reportKeys.get(key);
  }
  async putReportKey(key, id) {
    this.reportKeys.set(key, id);
  }
  async getScan(id) {
    const s = this.scans.get(id);
    return s && s.expire_at > this.now() ? structuredClone(s) : void 0;
  }
  async putScan(id, scan) {
    this.scans.set(id, structuredClone(scan));
  }
  async getScanKey(key) {
    return this.scanKeys.get(key);
  }
  async putScanKey(key, value) {
    this.scanKeys.set(key, value);
  }
  async getCache(key) {
    const hit = this.cache.get(key);
    if (!hit) return void 0;
    if (hit.expireAt < this.now()) {
      this.cache.delete(key);
      return void 0;
    }
    return { etag: hit.etag, body: hit.body, fetchedAt: hit.fetchedAt };
  }
  async putCache(key, value, ttlMs = 24 * 36e5) {
    const now = this.now();
    this.cache.set(key, { ...value, fetchedAt: now, expireAt: now + ttlMs });
  }
  async getFlags() {
    return { ...this.flags };
  }
  async setFlag(key, value) {
    this.flags[key] = value;
  }
  async getAdmin(githubId) {
    return this.admins.get(githubId);
  }
  async getAdminIdByLogin(login) {
    for (const [id, a] of this.admins) if (a.login.toLowerCase() === login.toLowerCase()) return id;
    return void 0;
  }
  async putAdmin(githubId, admin) {
    this.admins.set(githubId, admin);
  }
  async audit(entry) {
    this.auditLog.push(entry);
  }
};

// action/src/run.ts
var MARKER = "<!-- bahu-pala:risk-gate -->";
var SITE = "https://pr-gate-bahu-pala.com";
var MAX_COMMENT = 6e4;
var BANDS2 = ["Low", "Moderate", "High", "Critical"];
var input = (env2, name, def = "") => (env2[`INPUT_${name.toUpperCase()}`] ?? def).trim();
function shouldFail(band, failOn) {
  const i = BANDS2.findIndex((b) => b.toLowerCase() === failOn.toLowerCase());
  return i >= 0 && BANDS2.indexOf(band) >= i;
}
function buildComment(report, ref) {
  let body = renderMarkdown(report, ref);
  body += `

---
<sub>Deterministic analysis by [PR Risk Gate](${SITE}) \xB7 [How scores work](${SITE}/methodology) \xB7 no AI model scored this PR and no code left this runner.</sub>
${MARKER}`;
  if (body.length > MAX_COMMENT)
    body = `${body.slice(0, MAX_COMMENT - 200)}

_\u2026truncated. See the job summary for the full report._
${MARKER}`;
  return body;
}
function prNumber(env2) {
  const explicit = Number(input(env2, "pr-number"));
  if (Number.isInteger(explicit) && explicit > 0) return explicit;
  const path = env2.GITHUB_EVENT_PATH;
  if (path) {
    try {
      const ev = JSON.parse(readFileSync(path, "utf8"));
      if (ev.pull_request?.number) return ev.pull_request.number;
    } catch {
    }
  }
  throw new Error("No pull request found. Run on pull_request events or pass the pr-number input.");
}
async function upsertComment(doFetch, token, ref, body) {
  const base = `https://api.github.com/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/issues`;
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "bahu-pala-action",
    "Content-Type": "application/json"
  };
  let existing;
  for (let page = 1; page <= 5 && existing === void 0; page++) {
    const res2 = await doFetch(`${base}/${ref.number}/comments?per_page=100&page=${page}`, {
      headers
    });
    if (!res2.ok) throw new Error(`listing comments failed (${res2.status})`);
    const list = await res2.json();
    existing = list.find((c) => typeof c.body === "string" && c.body.includes(MARKER))?.id;
    if (list.length < 100) break;
  }
  const res = existing ? await doFetch(`${base}/comments/${existing}`, {
    method: "PATCH",
    headers,
    body: JSON.stringify({ body })
  }) : await doFetch(`${base}/${ref.number}/comments`, {
    method: "POST",
    headers,
    body: JSON.stringify({ body })
  });
  if (!res.ok) throw new Error(`writing the comment failed (${res.status})`);
}
async function run(opts) {
  const { env: env2 } = opts;
  const log = opts.log ?? (() => {
  });
  const doFetch = opts.fetchImpl ?? fetch;
  const token = input(env2, "github-token") || env2.GITHUB_TOKEN || "";
  const [owner, repo] = (env2.GITHUB_REPOSITORY ?? "").split("/");
  if (!owner || !repo) throw new Error("GITHUB_REPOSITORY is not set.");
  const ref = { owner, repo, number: prNumber(env2) };
  const store = new MemoryStore();
  const github = createGithubClient({
    token,
    store,
    fetchImpl: doFetch,
    timeoutMs: 2e4
  });
  const pull = await github.getPull(ref);
  const [{ files, partial }, commits] = await Promise.all([
    github.getFiles(ref, pull.changedFiles),
    github.getCommits(ref)
  ]);
  const prInput = { meta: pull.meta, body: pull.body, files, commits, partial };
  const registry = input(env2, "registry-checks", "true") === "false" ? {} : await createRegistryClient({ store, fetchImpl: doFetch }).lookup(
    extractDependencies(prInput)
  );
  const report = analyzePr(prInput, { registry, now: (opts.now ?? Date.now)() });
  const markdown = buildComment(report, ref);
  log(`Risk ${report.score}/100 (${report.band}), ${report.findings.length} findings`);
  if (env2.GITHUB_STEP_SUMMARY) appendFileSync(env2.GITHUB_STEP_SUMMARY, `${markdown}
`);
  if (env2.GITHUB_OUTPUT)
    appendFileSync(
      env2.GITHUB_OUTPUT,
      `score=${report.score}
band=${report.band}
findings=${report.findings.length}
`
    );
  let commented = false;
  if (input(env2, "comment", "true") !== "false") {
    try {
      await upsertComment(doFetch, token, ref, markdown);
      commented = true;
    } catch (e) {
      log(
        `::warning::Could not post the PR comment (${e.message}). See the job summary.`
      );
    }
  }
  return {
    report,
    markdown,
    commented,
    failed: shouldFail(report.band, input(env2, "fail-on", "none"))
  };
}

// action/src/main.ts
run({ env: process.env, log: (l) => console.log(l) }).then((r) => {
  if (r.failed) {
    console.log(
      `::error::PR Risk Gate: risk band ${r.report?.band} is at or above the fail-on threshold.`
    );
    process.exitCode = 1;
  }
}).catch((e) => {
  console.log(
    `::warning::PR Risk Gate could not analyze this pull request: ${e.message}`
  );
});
