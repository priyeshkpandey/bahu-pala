export type Severity = 'info' | 'low' | 'medium' | 'high' | 'critical';
export type CheckId =
  | 'C1'
  | 'C2'
  | 'C3'
  | 'C4'
  | 'C5'
  | 'C6'
  | 'C7'
  | 'C8'
  | 'C9'
  | 'C10'
  | 'C11'
  | 'C12';
export type Band = 'Low' | 'Moderate' | 'High' | 'Critical';
export type Ecosystem = 'npm' | 'pypi' | 'crates' | 'go';

export interface PrFile {
  path: string;
  status: 'added' | 'modified' | 'removed' | 'renamed' | 'copied' | 'changed' | 'unchanged';
  additions: number;
  deletions: number;
  /** Unified diff hunks as returned by GitHub. Absent for binary/huge files and in triage mode. */
  patch?: string;
}

export interface PrMeta {
  owner: string;
  repo: string;
  number: number;
  title: string;
  authorLogin: string;
  authorType: 'User' | 'Bot' | 'Organization' | string;
  headRef: string;
  baseRef: string;
  headSha: string;
  draft?: boolean;
}

export interface PrCommit {
  message: string;
  authorLogin?: string;
}

export interface PrInput {
  meta: PrMeta;
  body: string;
  files: PrFile[];
  commits: PrCommit[];
  /** True when the file list was truncated (more than the fetched limit). */
  partial?: boolean;
  /** Real commit count when `commits` holds only the most recent few (triage mode). */
  commitCount?: number;
}

export interface Finding {
  checkId: CheckId;
  severity: Severity;
  file?: string;
  line?: number;
  title: string;
  /** <= 120 chars, secrets masked. */
  evidence: string;
  whyItMatters: string;
  whatToVerify: string;
  /** Score contribution (before the per-check cap). Info findings carry 0. */
  points: number;
}

export interface RegistryResult {
  /** 'unknown' = lookup failed or ecosystem unsupported; never an error. */
  exists: boolean | 'unknown';
  createdAt?: string;
  weeklyDownloads?: number;
}

export interface CheckContext {
  /** Keyed `${ecosystem}:${name}`. Fetched by the server; core stays pure. */
  registry: Record<string, RegistryResult>;
  /** Epoch ms, injected for determinism. */
  now: number;
}

export interface Check {
  id: CheckId;
  /** 'meta' checks work without diff patches (triage mode); 'patch' checks need them. */
  requires: 'meta' | 'patch';
  run(input: PrInput, ctx: CheckContext): Finding[];
}

export interface BreakdownItem {
  checkId: CheckId;
  label: string;
  points: number;
  max: number;
}

export interface RankedFile {
  path: string;
  risk: number;
  reasons: string[];
  additions: number;
  deletions: number;
}

export interface AiSignal {
  kind: 'co-author' | 'generated-with' | 'bot-author' | 'branch' | 'body';
  detail: string;
}

export interface ChecklistItem {
  checkId: CheckId | 'general';
  text: string;
}

export interface Report {
  engineVersion: string;
  score: number;
  band: Band;
  criticalFloorApplied: boolean;
  breakdown: BreakdownItem[];
  findings: Finding[];
  fileRanking: RankedFile[];
  /** Share of total file risk held by the top 3 files; null when the PR has fewer than 6 ranked files. */
  top3RiskShare: number | null;
  noiseFiles: string[];
  checklist: ChecklistItem[];
  aiSignals: AiSignal[];
  depBot: boolean;
  partial: boolean;
  stats: {
    files: number;
    additions: number;
    deletions: number;
    effectiveLoc: number;
    /** Files only renamed/copied, and lines detected as moved (both discounted in size math). */
    pureRenames?: number;
    movedLines?: number;
  };
  checksFired: CheckId[];
}

export type TriageFlag =
  | 'no_tests'
  | 'sensitive_path'
  | 'deps_changed'
  | 'ci_changed'
  | 'ci_failing'
  | 'draft'
  | 'many_files'
  | 'no_lockfile';

/** One row of the repo review queue. Metadata-only; never a verdict. */
export interface TriageRow {
  number: number;
  /** <= 120 chars. Untrusted text: render with textContent only. */
  title: string;
  author: { login: string; type: string };
  isDraft: boolean;
  createdAt: string;
  updatedAt: string;
  filesTotal: number;
  additions: number;
  deletions: number;
  headSha: string;
  triageScore: number;
  triageBand: Band;
  flags: TriageFlag[];
  /** Up to 3 templated reasons. */
  reasons: string[];
  ciState: 'success' | 'failure' | 'pending' | 'none';
  reviewState: 'none' | 'approved' | 'changes_requested' | 'review_required' | 'commented';
  aiSignal: boolean;
  depBot: boolean;
  priority: number;
  confidence: 'metadata';
}
