export interface Flags {
  [key: string]: unknown;
}

export interface ScanDoc {
  id: string;
  owner: string;
  repo: string;
  created_at: string;
  /** Epoch ms; Firestore TTL field (7 days). */
  expire_at: number;
  open_total: number;
  scanned: number;
  truncated: boolean;
  pages: number;
  /** Raw GitHub cursor for the next page, or null when the scan is complete. */
  next_cursor: string | null;
  rows: import('../../core/types.ts').TriageRow[];
}

export interface LlmUsage {
  calls: number;
  in_tokens: number;
  out_tokens: number;
  cost_micro_usd: number;
  failures: number;
  fallbacks: number;
}

export interface CompareLabel {
  item_id: string;
  label_type: 'match' | 'category' | 'finding_truth';
  value: 'correct' | 'wrong' | 'true_positive' | 'false_positive';
  admin_id: number;
  ts: string;
}

export interface AuditEntry {
  ts: string;
  login: string;
  action: string;
  detail?: string;
}

/** App state. Firestore in prod (STORAGE=gcp), in-memory for dev/tests. */
export interface Store {
  getReport(id: string): Promise<unknown | undefined>;
  putReport(id: string, report: unknown): Promise<void>;
  /** Shallow-merges derived fields (e.g. `comparison`) into a stored report. */
  mergeReport(id: string, patch: Record<string, unknown>): Promise<void>;
  /** Admin classifications of unknown bots (`botRegistry/overrides`): login(lowercase) -> class. */
  /** `publicStats/current` and `publicStats/baseline` documents (counts only; no names). */
  getStatsDoc(id: 'current' | 'baseline'): Promise<Record<string, unknown> | undefined>;
  putStatsDoc(id: 'current' | 'baseline', data: Record<string, unknown>): Promise<void>;
  /** `llmUsage/{yyyy-mm-dd}`: atomic counters for the budget guard (cost_usd in micro-dollars to stay integral). */
  getLlmUsage(day: string): Promise<LlmUsage>;
  addLlmUsage(day: string, delta: Partial<LlmUsage>): Promise<void>;
  /** `llmCache/{sha256}`: model OUTPUT only (never input text). */
  getLlmCache(
    key: string,
  ): Promise<
    { output: unknown; provider: string; model: string; promptVersion: string } | undefined
  >;
  putLlmCache(
    key: string,
    value: { output: unknown; provider: string; model: string; promptVersion: string },
    ttlMs: number,
  ): Promise<void>;
  getBotOverrides(): Promise<
    Record<string, { class: 'ai_reviewer' | 'other_bot' | 'human'; product?: string }>
  >;
  setBotOverride(
    login: string,
    value: { class: 'ai_reviewer' | 'other_bot' | 'human'; product?: string },
  ): Promise<void>;
  /** Admin calibration labels (`compareLabels`). */
  putLabel(label: CompareLabel): Promise<void>;
  listLabels(limit?: number): Promise<CompareLabel[]>;
  /** Maps a report cache key (owner__repo__pr__sha__engine) to a report id. */
  getReportId(key: string): Promise<string | undefined>;
  putReportKey(key: string, id: string): Promise<void>;
  getScan(id: string): Promise<ScanDoc | undefined>;
  putScan(id: string, scan: ScanDoc): Promise<void>;
  /** Recent scan per repo (owner__repo), used to reuse scans for 10 minutes. */
  getScanKey(key: string): Promise<{ scan_id: string; created_at: number } | undefined>;
  putScanKey(key: string, value: { scan_id: string; created_at: number }): Promise<void>;
  getCache(key: string): Promise<{ etag?: string; body: unknown; fetchedAt: number } | undefined>;
  putCache(key: string, value: { etag?: string; body: unknown }, ttlMs?: number): Promise<void>;
  getFlags(): Promise<Flags>;
  setFlag(key: string, value: unknown): Promise<void>;
  getAdmin(githubId: number): Promise<{ login: string; firstLoginAt: string } | undefined>;
  /** Numeric id already pinned for this (case-insensitive) login, if any. Prevents a re-registered username from becoming admin. */
  getAdminIdByLogin(login: string): Promise<number | undefined>;
  putAdmin(githubId: number, admin: { login: string; firstLoginAt: string }): Promise<void>;
  audit(entry: AuditEntry): Promise<void>;
}
