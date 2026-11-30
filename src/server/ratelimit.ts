import { createHash } from 'node:crypto';

/** In-memory token bucket per key. Acceptable at max-instances=3 (limits are per instance). */
export class TokenBucketLimiter {
  private buckets = new Map<string, { tokens: number; last: number }>();

  constructor(
    private readonly capacity: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
    private readonly maxKeys = 50_000,
  ) {}

  take(key: string): { ok: true } | { ok: false; retryAfterSec: number } {
    const t = this.now();
    const refillPerMs = this.capacity / this.windowMs;
    const b = this.buckets.get(key) ?? { tokens: this.capacity, last: t };
    b.tokens = Math.min(this.capacity, b.tokens + (t - b.last) * refillPerMs);
    b.last = t;
    this.buckets.delete(key); // re-insert to keep Map ordered by recency
    if (b.tokens >= 1) {
      b.tokens -= 1;
      this.set(key, b);
      return { ok: true };
    }
    this.set(key, b);
    return {
      ok: false,
      retryAfterSec: Math.max(1, Math.ceil((1 - b.tokens) / refillPerMs / 1000)),
    };
  }

  private set(key: string, b: { tokens: number; last: number }) {
    this.buckets.set(key, b);
    if (this.buckets.size > this.maxKeys) {
      const oldest = this.buckets.keys().next().value;
      if (oldest !== undefined) this.buckets.delete(oldest);
    }
  }
}

/** sha256(ip + dailySalt + pepper). Memory-only: never logged, stored or sent to Pub/Sub/BigQuery. */
export function ipHash(ip: string, nowMs: number, pepper: string): string {
  const day = new Date(nowMs).toISOString().slice(0, 10);
  return createHash('sha256').update(`${ip}|${day}|${pepper}`).digest('hex');
}
