import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export interface Session {
  /** Numeric GitHub user id (admins are matched by id, never by login alone). */
  id: number;
  login: string;
  csrf: string;
  exp: number; // epoch ms
}

export const SESSION_TTL_MS = 12 * 3600_000;
export const SESSION_COOKIE = 'bp_session';
export const STATE_COOKIE = 'bp_oauth';

const mac = (secret: string, data: string) =>
  createHmac('sha256', secret).update(data).digest('base64url');

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** HMAC-signed value: base64url(json).signature. Tampered or expired values verify as null. */
export function signSession(
  secret: string,
  s: Omit<Session, 'csrf' | 'exp'>,
  now: number,
): { cookie: string; session: Session } {
  const session: Session = {
    ...s,
    csrf: randomBytes(16).toString('hex'),
    exp: now + SESSION_TTL_MS,
  };
  const body = Buffer.from(JSON.stringify(session)).toString('base64url');
  return { cookie: `${body}.${mac(secret, body)}`, session };
}

export function verifySession(
  secret: string,
  cookie: string | undefined,
  now: number,
): Session | null {
  if (!cookie) return null;
  const [body, sig] = cookie.split('.');
  if (!body || !sig || !safeEqual(sig, mac(secret, body))) return null;
  try {
    const s = JSON.parse(Buffer.from(body, 'base64url').toString()) as Session;
    if (
      typeof s.id !== 'number' ||
      typeof s.csrf !== 'string' ||
      typeof s.exp !== 'number' ||
      s.exp <= now
    )
      return null;
    return s;
  } catch {
    return null;
  }
}

export const newState = () => randomBytes(16).toString('hex');
