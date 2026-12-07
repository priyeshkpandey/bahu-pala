import type { AuditEntry, CompareLabel, Flags, LlmUsage, ScanDoc, Store } from './store.ts';

export class MemoryStore implements Store {
  /** `now` is injectable so tests with a fixed clock never drift against real time (TTL checks use it). */
  constructor(private readonly now: () => number = Date.now) {}

  private reports = new Map<string, unknown>();
  private scans = new Map<string, ScanDoc>();
  private scanKeys = new Map<string, { scan_id: string; created_at: number }>();
  private reportKeys = new Map<string, string>();
  private cache = new Map<
    string,
    { etag?: string; body: unknown; fetchedAt: number; expireAt: number }
  >();
  private flags: Flags = {};
  private admins = new Map<number, { login: string; firstLoginAt: string }>();
  readonly auditLog: AuditEntry[] = [];

  async getReport(id: string) {
    return this.reports.get(id);
  }
  async putReport(id: string, report: unknown) {
    this.reports.set(id, report);
  }
  async mergeReport(id: string, patch: Record<string, unknown>) {
    const cur = this.reports.get(id);
    if (cur && typeof cur === 'object') this.reports.set(id, { ...(cur as object), ...patch });
  }
  private llmUsage = new Map<string, LlmUsage>();
  async getLlmUsage(day: string): Promise<LlmUsage> {
    return {
      calls: 0,
      in_tokens: 0,
      out_tokens: 0,
      cost_micro_usd: 0,
      failures: 0,
      fallbacks: 0,
      ...this.llmUsage.get(day),
    };
  }
  async addLlmUsage(day: string, delta: Partial<LlmUsage>) {
    const cur = await this.getLlmUsage(day);
    for (const k of Object.keys(delta) as Array<keyof LlmUsage>) cur[k] += delta[k] ?? 0;
    this.llmUsage.set(day, cur);
  }
  readonly llmCache = new Map<
    string,
    { output: unknown; provider: string; model: string; promptVersion: string; expireAt: number }
  >();
  async getLlmCache(key: string) {
    const hit = this.llmCache.get(key);
    return hit && hit.expireAt > this.now() ? hit : undefined;
  }
  async putLlmCache(
    key: string,
    value: { output: unknown; provider: string; model: string; promptVersion: string },
    ttlMs: number,
  ) {
    this.llmCache.set(key, { ...value, expireAt: this.now() + ttlMs });
  }
  private statsDocs = new Map<string, Record<string, unknown>>();
  async getStatsDoc(id: 'current' | 'baseline') {
    return this.statsDocs.get(id);
  }
  async putStatsDoc(id: 'current' | 'baseline', data: Record<string, unknown>) {
    this.statsDocs.set(id, structuredClone(data));
  }
  private botOverrides: Record<
    string,
    { class: 'ai_reviewer' | 'other_bot' | 'human'; product?: string }
  > = {};
  async getBotOverrides() {
    return { ...this.botOverrides };
  }
  async setBotOverride(
    login: string,
    value: { class: 'ai_reviewer' | 'other_bot' | 'human'; product?: string },
  ) {
    this.botOverrides[login.toLowerCase()] = value;
  }
  readonly labels = new Map<string, CompareLabel>();
  async putLabel(label: CompareLabel) {
    this.labels.set(`${label.item_id}__${label.label_type}`, label);
  }
  async listLabels(limit = 5000) {
    return [...this.labels.values()].slice(0, limit);
  }
  async getReportId(key: string) {
    return this.reportKeys.get(key);
  }
  async putReportKey(key: string, id: string) {
    this.reportKeys.set(key, id);
  }
  async getScan(id: string) {
    const s = this.scans.get(id);
    return s && s.expire_at > this.now() ? structuredClone(s) : undefined;
  }
  async putScan(id: string, scan: ScanDoc) {
    this.scans.set(id, structuredClone(scan));
  }
  async getScanKey(key: string) {
    return this.scanKeys.get(key);
  }
  async putScanKey(key: string, value: { scan_id: string; created_at: number }) {
    this.scanKeys.set(key, value);
  }
  async getCache(key: string) {
    const hit = this.cache.get(key);
    if (!hit) return undefined;
    if (hit.expireAt < this.now()) {
      this.cache.delete(key);
      return undefined;
    }
    return { etag: hit.etag, body: hit.body, fetchedAt: hit.fetchedAt };
  }
  async putCache(key: string, value: { etag?: string; body: unknown }, ttlMs = 24 * 3600_000) {
    const now = this.now();
    this.cache.set(key, { ...value, fetchedAt: now, expireAt: now + ttlMs });
  }
  async getFlags() {
    return { ...this.flags };
  }
  async setFlag(key: string, value: unknown) {
    this.flags[key] = value;
  }
  async getAdmin(githubId: number) {
    return this.admins.get(githubId);
  }
  async getAdminIdByLogin(login: string) {
    for (const [id, a] of this.admins) if (a.login.toLowerCase() === login.toLowerCase()) return id;
    return undefined;
  }
  async putAdmin(githubId: number, admin: { login: string; firstLoginAt: string }) {
    this.admins.set(githubId, admin);
  }
  async audit(entry: AuditEntry) {
    this.auditLog.push(entry);
  }
}
