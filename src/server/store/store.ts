export interface Flags {
  [key: string]: unknown;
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
  /** Maps a report cache key (owner__repo__pr__sha__engine) to a report id. */
  getReportId(key: string): Promise<string | undefined>;
  putReportKey(key: string, id: string): Promise<void>;
  getCache(key: string): Promise<{ etag?: string; body: unknown; fetchedAt: number } | undefined>;
  putCache(key: string, value: { etag?: string; body: unknown }, ttlMs?: number): Promise<void>;
  getFlags(): Promise<Flags>;
  setFlag(key: string, value: unknown): Promise<void>;
  getAdmin(githubId: number): Promise<{ login: string; firstLoginAt: string } | undefined>;
  putAdmin(githubId: number, admin: { login: string; firstLoginAt: string }): Promise<void>;
  audit(entry: AuditEntry): Promise<void>;
}
