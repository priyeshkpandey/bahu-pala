import { describe, expect, it } from 'vitest';
import { parseGithubUrl } from '../../src/core/parse-url.ts';

describe('parseGithubUrl', () => {
  it('accepts a PR URL, tails, query and hash', () => {
    expect(parseGithubUrl('https://github.com/facebook/react/pull/123')).toEqual({
      ok: true,
      kind: 'pr',
      owner: 'facebook',
      repo: 'react',
      number: 123,
    });
    expect(parseGithubUrl(' https://github.com/a/b.js/pull/9/files?w=1#diff ')).toMatchObject({
      ok: true,
      repo: 'b.js',
      number: 9,
    });
  });
  it.each([
    'http://github.com/a/b/pull/1',
    'https://github.com@evil.com/a/b/pull/1',
    'https://github.com.evil.com/a/b/pull/1',
    'https://evil.com/github.com/a/b/pull/1',
    'https://github.com:8080/a/b/pull/1',
    'https://user:pw@github.com/a/b/pull/1',
    'https://github.com/a/b/pull/0',
    'https://github.com/a/b/pull/1/../../x',
    'https://github.com/../b/pull/1',
    'https://github.com/a/%2e%2e/pull/1',
    'https://api.github.com/repos/a/b/pulls/1',
    'javascript:alert(1)',
    '',
  ])('rejects %s', (u) => {
    expect(parseGithubUrl(u).ok).toBe(false);
  });
  it('distinguishes non-PR GitHub URLs', () => {
    const r = parseGithubUrl('https://github.com/a/b/issues/3');
    expect(r).toMatchObject({ ok: false, code: 'NOT_A_PR' });
  });
});
