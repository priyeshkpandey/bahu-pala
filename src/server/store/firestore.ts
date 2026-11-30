import { createHash } from 'node:crypto';
import { Firestore } from '@google-cloud/firestore';
import type { AuditEntry, Flags, Store } from './store.ts';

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
  async putAdmin(githubId: number, admin: { login: string; firstLoginAt: string }) {
    await this.db
      .collection('adminUsers')
      .doc(String(githubId))
      .set({ login: admin.login, first_login_at: admin.firstLoginAt });
  }
  async audit(entry: AuditEntry) {
    await this.db
      .collection('adminAudit')
      .add({ ...entry, expire_at: new Date(Date.now() + 365 * 86_400_000) });
  }
}
