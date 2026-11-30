import type { AuditEntry, Flags, Store } from './store.ts';

export class MemoryStore implements Store {
  private reports = new Map<string, unknown>();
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
  async getReportId(key: string) {
    return this.reportKeys.get(key);
  }
  async putReportKey(key: string, id: string) {
    this.reportKeys.set(key, id);
  }
  async getCache(key: string) {
    const hit = this.cache.get(key);
    if (!hit) return undefined;
    if (hit.expireAt < Date.now()) {
      this.cache.delete(key);
      return undefined;
    }
    return { etag: hit.etag, body: hit.body, fetchedAt: hit.fetchedAt };
  }
  async putCache(key: string, value: { etag?: string; body: unknown }, ttlMs = 24 * 3600_000) {
    const now = Date.now();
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
  async putAdmin(githubId: number, admin: { login: string; firstLoginAt: string }) {
    this.admins.set(githubId, admin);
  }
  async audit(entry: AuditEntry) {
    this.auditLog.push(entry);
  }
}
