import { OAuth2Client } from 'google-auth-library';

/** Verifies a Cloud Scheduler OIDC token: signature, audience and the expected service-account email. */
export function createOidcVerifier(opts: {
  audience?: string | string[];
  email: string;
}): (token: string) => Promise<boolean> {
  const client = new OAuth2Client();
  return async (token) => {
    if (!opts.audience || opts.audience.length === 0) return false;
    try {
      const ticket = await client.verifyIdToken({ idToken: token, audience: opts.audience });
      const p = ticket.getPayload();
      return Boolean(p?.email_verified) && p?.email === opts.email;
    } catch {
      return false;
    }
  };
}
