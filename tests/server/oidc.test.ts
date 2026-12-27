import { describe, expect, it } from 'vitest';
import { createOidcVerifier } from '../../src/server/auth/oidc.ts';

describe('createOidcVerifier', () => {
  it('rejects everything when no audience is configured (string, empty or empty list)', async () => {
    for (const audience of [undefined, [] as string[], ''])
      expect(await createOidcVerifier({ audience, email: 'a@b.c' })('token')).toBe(false);
  });
  it('rejects a malformed token without throwing', async () => {
    expect(
      await createOidcVerifier({ audience: ['https://a', 'https://b'], email: 'a@b.c' })('nope'),
    ).toBe(false);
  });
});
