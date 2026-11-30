import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { env } from '../config.ts';
import type { Deps } from '../deps.ts';
import type { Session } from './session.ts';
import {
  newState,
  SESSION_COOKIE,
  SESSION_TTL_MS,
  STATE_COOKIE,
  safeEqual,
  signSession,
  verifySession,
} from './session.ts';

export interface OAuthOptions {
  clientId?: string;
  clientSecret?: string;
  secret: string;
  allowLogins: string[];
  publicUrl?: string;
  fetchImpl?: typeof fetch;
}

const secure = (c: Context) =>
  (c.req.header('x-forwarded-proto') ?? new URL(c.req.url).protocol.replace(':', '')) === 'https';

/** GitHub OAuth web flow for the admin dashboard. Failure paths are always a plain 404 (no hints). */
export function createAuth(deps: Deps, o: OAuthOptions) {
  const doFetch = o.fetchImpl ?? fetch;
  const origin = (c: Context) => o.publicUrl ?? new URL(c.req.url).origin;
  const adminCache = new Map<number, number>(); // id -> verified-until

  async function isAdmin(s: Session): Promise<boolean> {
    const until = adminCache.get(s.id);
    if (until && until > deps.now()) return true;
    const admin = await deps.store.getAdmin(s.id).catch(() => undefined);
    if (!admin) return false;
    adminCache.set(s.id, deps.now() + 60_000);
    return true;
  }

  return {
    session(c: Context): Session | null {
      return verifySession(o.secret, getCookie(c, SESSION_COOKIE), deps.now());
    },

    /** Resolves the admin session or null (callers respond 404). Re-checks the allow-list store by numeric id. */
    async admin(c: Context): Promise<Session | null> {
      const s = this.session(c);
      return s && (await isAdmin(s)) ? s : null;
    },

    login(c: Context): Response | Promise<Response> {
      if (!o.clientId || !o.clientSecret) return c.notFound();
      const state = newState();
      setCookie(c, STATE_COOKIE, state, {
        httpOnly: true,
        secure: secure(c),
        sameSite: 'Lax',
        path: '/auth',
        maxAge: 600,
      });
      const q = new URLSearchParams({
        client_id: o.clientId,
        redirect_uri: `${origin(c)}/auth/callback`,
        state,
        allow_signup: 'false',
      });
      return c.redirect(`https://github.com/login/oauth/authorize?${q}`);
    },

    async callback(c: Context): Promise<Response> {
      const state = c.req.query('state') ?? '';
      const code = c.req.query('code') ?? '';
      const cookieState = getCookie(c, STATE_COOKIE) ?? '';
      deleteCookie(c, STATE_COOKIE, { path: '/auth' });
      if (!o.clientId || !o.clientSecret || !code || !state || !safeEqual(state, cookieState))
        return c.notFound();
      try {
        const tok = await doFetch('https://github.com/login/oauth/access_token', {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'User-Agent': 'bahu-pala',
          },
          body: JSON.stringify({
            client_id: o.clientId,
            client_secret: o.clientSecret,
            code,
            redirect_uri: `${origin(c)}/auth/callback`,
          }),
          signal: AbortSignal.timeout(8000),
        });
        const accessToken = ((await tok.json()) as { access_token?: string }).access_token;
        if (!accessToken) return c.notFound();
        const u = await doFetch('https://api.github.com/user', {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: 'application/vnd.github+json',
            'User-Agent': 'bahu-pala',
          },
          signal: AbortSignal.timeout(8000),
        });
        const user = (await u.json()) as { id?: number; login?: string };
        if (typeof user.id !== 'number' || typeof user.login !== 'string') return c.notFound();
        // Allowed if already known by numeric id, or first login of an allow-listed login (then pinned by id).
        const known = await deps.store.getAdmin(user.id).catch(() => undefined);
        if (!known) {
          // First login of an allow-listed login pins its numeric id. A login already pinned to another id
          // (e.g. a released username re-registered by someone else) is refused.
          if (!o.allowLogins.includes(user.login.toLowerCase())) return c.notFound();
          if ((await deps.store.getAdminIdByLogin(user.login).catch(() => 0)) !== undefined)
            return c.notFound();
          await deps.store.putAdmin(user.id, {
            login: user.login,
            firstLoginAt: new Date(deps.now()).toISOString(),
          });
        }
        const { cookie } = signSession(o.secret, { id: user.id, login: user.login }, deps.now());
        setCookie(c, SESSION_COOKIE, cookie, {
          httpOnly: true,
          secure: secure(c),
          sameSite: 'Lax',
          path: '/',
          maxAge: SESSION_TTL_MS / 1000,
        });
        void deps.store
          .audit({ ts: new Date(deps.now()).toISOString(), login: user.login, action: 'login' })
          .catch(() => {});
        return c.redirect('/admin');
      } catch {
        return c.notFound();
      }
    },

    logout(c: Context): Response {
      deleteCookie(c, SESSION_COOKIE, { path: '/' });
      return c.json({ ok: true });
    },
  };
}

export type Auth = ReturnType<typeof createAuth>;
export const authOptionsFromEnv = (): OAuthOptions => ({
  clientId: env.oauthClientId,
  clientSecret: env.oauthClientSecret,
  secret: env.sessionSecret,
  allowLogins: env.adminLogins,
  publicUrl: env.publicUrl,
});
