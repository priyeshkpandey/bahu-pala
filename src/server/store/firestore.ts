import { createHash } from 'node:crypto';
import { FieldValue, Firestore } from '@google-cloud/firestore';
import type { AuditEntry, CompareLabel, Flags, LlmUsage, ScanDoc, Store } from './store.ts';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
/** Cache keys are namespaced by prefix: `gh:` -> ghCache, `reg:` -> registryCache. */
const cacheCollection = (key: string) => (key.startsWith('reg:') ? 'registryCache' : 'ghCache');

export class FirestoreStore implements Store {
  private db: Firestore;

  constructor(db?: Firestore) {
    this.db = db ?? new Firestore({ ignoreUndefinedProperties: true });
  }

  async getReport(id: string) {
    const snap = await this.db.collection('reports').doc(id).get();
    return snap.exists ? snap.data() : undefined;
  }
  async putReport(id: string, report: unknown) {
    await this.db
      .collection('reports')
      .doc(id)
      .set(report as FirebaseFirestore.DocumentData);
  }
  async mergeReport(id: string, patch: Record<string, unknown>) {
    await this.db
      .collection('reports')
      .doc(id)
      .set(patch as FirebaseFirestore.DocumentData, { merge: true });
  }
  async getLlmUsage(day: string): Promise<LlmUsage> {
    const d = (await this.db.collection('llmUsage').doc(day).get()).data() ?? {};
    return {
      calls: d.calls ?? 0,
      in_tokens: d.in_tokens ?? 0,
      out_tokens: d.out_tokens ?? 0,
      cost_micro_usd: d.cost_micro_usd ?? 0,
      failures: d.failures ?? 0,
      fallbacks: d.fallbacks ?? 0,
    };
  }
  async addLlmUsage(day: string, delta: Partial<LlmUsage>) {
    const inc: Record<string, FirebaseFirestore.FieldValue> = {};
    for (const [k, v] of Object.entries(delta)) if (v) inc[k] = FieldValue.increment(v);
    await this.db
      .collection('llmUsage')
      .doc(day)
      .set({ ...inc, day }, { merge: true });
  }
  async getLlmCache(key: string) {
    const d = (await this.db.collection('llmCache').doc(key).get()).data();
    if (!d || (d.expire_at?.toDate?.()?.getTime?.() ?? 0) < Date.now()) return undefined;
    return {
      output: JSON.parse(String(d.output)),
      provider: String(d.provider),
      model: String(d.model),
      promptVersion: String(d.prompt_version),
    };
  }
  async putLlmCache(
    key: string,
    value: { output: unknown; provider: string; model: string; promptVersion: string },
    ttlMs: number,
  ) {
    await this.db
      .collection('llmCache')
      .doc(key)
      .set({
        output: JSON.stringify(value.output),
        provider: value.provider,
        model: value.model,
        prompt_version: value.promptVersion,
        created_at: new Date(),
        expire_at: new Date(Date.now() + ttlMs),
      });
  }
  async getStatsDoc(id: 'current' | 'baseline') {
    return (await this.db.collection('publicStats').doc(id).get()).data();
  }
  async putStatsDoc(id: 'current' | 'baseline', data: Record<string, unknown>) {
    await this.db.collection('publicStats').doc(id).set(data);
  }
  async getBotOverrides() {
    const d = (await this.db.collection('botRegistry').doc('overrides').get()).data() ?? {};
    return d as Record<string, { class: 'ai_reviewer' | 'other_bot' | 'human'; product?: string }>;
  }
  async setBotOverride(
    login: string,
    value: { class: 'ai_reviewer' | 'other_bot' | 'human'; product?: string },
  ) {
    await this.db
      .collection('botRegistry')
      .doc('overrides')
      .set({ [login.toLowerCase()]: value }, { merge: true });
  }
  async putLabel(label: CompareLabel) {
    await this.db
      .collection('compareLabels')
      .doc(`${label.item_id}__${label.label_type}`)
      .set(label);
  }
  async listLabels(limit = 5000) {
    const snap = await this.db.collection('compareLabels').limit(limit).get();
    return snap.docs.map((d) => d.data() as CompareLabel);
  }
  async getReportId(key: string) {
    const snap = await this.db.collection('reportKeys').doc(sha(key)).get();
    const id = snap.data()?.id;
    return typeof id === 'string' ? id : undefined;
  }
  async putReportKey(key: string, id: string) {
    await this.db
      .collection('reportKeys')
      .doc(sha(key))
      .set({ id, key_prefix: key.slice(0, 80), created_at: new Date() });
  }

  async getScan(id: string) {
    const d = (await this.db.collection('scans').doc(id).get()).data();
    if (!d) return undefined;
    const expireAt = d.expire_at?.toDate?.()?.getTime?.() ?? 0;
    if (expireAt < Date.now()) return undefined;
    return { ...(d as Omit<ScanDoc, 'expire_at'>), expire_at: expireAt } as ScanDoc;
  }
  async putScan(id: string, scan: ScanDoc) {
    await this.db
      .collection('scans')
      .doc(id)
      .set({ ...scan, expire_at: new Date(scan.expire_at) });
  }
  async getScanKey(key: string) {
    const d = (await this.db.collection('scanKeys').doc(sha(key)).get()).data();
    return d ? { scan_id: String(d.scan_id), created_at: Number(d.created_at) } : undefined;
  }
  async putScanKey(key: string, value: { scan_id: string; created_at: number }) {
    await this.db
      .collection('scanKeys')
      .doc(sha(key))
      .set({ ...value, expire_at: new Date(value.created_at + 600_000) });
  }
  async getCache(key: string) {
    const snap = await this.db.collection(cacheCollection(key)).doc(sha(key)).get();
    const d = snap.data();
    if (!d || typeof d.body !== 'string') return undefined;
    const expireAt: Date | undefined = d.expire_at?.toDate?.();
    if (expireAt && expireAt.getTime() < Date.now()) return undefined;
    return {
      etag: d.etag as string | undefined,
      body: JSON.parse(d.body) as unknown,
      fetchedAt: (d.fetched_at?.toDate?.() as Date | undefined)?.getTime() ?? 0,
    };
  }
  async putCache(key: string, value: { etag?: string; body: unknown }, ttlMs = 24 * 3600_000) {
    const now = Date.now();
    await this.db
      .collection(cacheCollection(key))
      .doc(sha(key))
      .set({
        etag: value.etag ?? null,
        body: JSON.stringify(value.body), // string: avoids Firestore nesting/undefined limits
        fetched_at: new Date(now),
        expire_at: new Date(now + ttlMs), // TTL policy field
      });
  }

  async getFlags(): Promise<Flags> {
    const snap = await this.db.collection('flags').get();
    const out: Flags = {};
    for (const d of snap.docs) out[d.id] = d.data().value;
    return out;
  }
  async setFlag(key: string, value: unknown) {
    await this.db.collection('flags').doc(key).set({ value });
  }
  async getAdmin(githubId: number) {
    const d = (await this.db.collection('adminUsers').doc(String(githubId)).get()).data();
    return d ? { login: String(d.login), firstLoginAt: String(d.first_login_at) } : undefined;
  }
  async getAdminIdByLogin(login: string) {
    const snap = await this.db
      .collection('adminUsers')
      .where('login_lc', '==', login.toLowerCase())
      .limit(1)
      .get();
    const id = snap.docs[0]?.id;
    return id ? Number(id) : undefined;
  }
  async putAdmin(githubId: number, admin: { login: string; firstLoginAt: string }) {
    await this.db.collection('adminUsers').doc(String(githubId)).set({
      login: admin.login,
      login_lc: admin.login.toLowerCase(),
      first_login_at: admin.firstLoginAt,
    });
  }
  async audit(entry: AuditEntry) {
    await this.db
      .collection('adminAudit')
      .add({ ...entry, expire_at: new Date(Date.now() + 365 * 86_400_000) });
  }
}
