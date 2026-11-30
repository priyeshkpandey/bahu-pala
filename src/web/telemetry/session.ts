import { fnv, ulid } from './ids.ts';

const IDLE_MS = 30 * 60_000;

/** Global Privacy Control / Do Not Track: ids become session-only and the event set is reduced. */
export const gpc: boolean = (() => {
  try {
    const n = navigator as Navigator & { globalPrivacyControl?: boolean };
    return n.globalPrivacyControl === true || navigator.doNotTrack === '1';
  } catch {
    return false;
  }
})();

const mem: Record<string, string> = {};

function read(store: 'local' | 'session', key: string): string | null {
  try {
    return (store === 'local' ? localStorage : sessionStorage).getItem(key);
  } catch {
    return mem[key] ?? null;
  }
}
function write(store: 'local' | 'session', key: string, v: string): void {
  mem[key] = v;
  try {
    (store === 'local' ? localStorage : sessionStorage).setItem(key, v);
  } catch {
    // storage blocked (private mode / disabled): in-memory fallback above
  }
}

let visitor = '';
export function visitorId(): string {
  if (visitor) return visitor;
  // GPC/DNT: never persisted, a new random id per page load.
  const existing = gpc ? null : read('local', 'bp_vid');
  visitor = existing ?? ulid();
  if (!gpc && !existing) write('local', 'bp_vid', visitor);
  return visitor;
}

/** Holdout for the social-proof experiment: 10% of visitors see no stats strip. */
export function expStats(): 'on' | 'off' {
  return fnv(visitorId()) % 10 === 0 ? 'off' : 'on';
}

/** Returns the current session id, rotating it after 30 min idle. `fresh` is true when a new session began. */
export function session(): { id: string; fresh: boolean } {
  const now = Date.now();
  const id = read('session', 'bp_sid');
  const last = Number(read('session', 'bp_last') ?? 0);
  write('session', 'bp_last', String(now));
  if (id && now - last < IDLE_MS) return { id, fresh: false };
  const next = ulid();
  write('session', 'bp_sid', next);
  return { id: next, fresh: true };
}
