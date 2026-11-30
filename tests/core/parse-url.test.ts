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

describe('parseGithubUrl (repo kind)', () => {
  it.each([
    ['https://github.com/honojs/hono', 'honojs', 'hono'],
    ['https://github.com/honojs/hono/', 'honojs', 'hono'],
    ['https://github.com/honojs/hono.git', 'honojs', 'hono'],
    ['https://github.com/honojs/hono/pulls', 'honojs', 'hono'],
    ['https://github.com/honojs/hono/pulls?q=is%3Aopen', 'honojs', 'hono'],
    ['https://github.com/a/b.js', 'a', 'b.js'],
  ])('accepts %s', (u, owner, repo) => {
    expect(parseGithubUrl(u)).toEqual({ ok: true, kind: 'repo', owner, repo });
  });
  it('gives a helpful error for owner-only URLs', () => {
    expect(parseGithubUrl('https://github.com/honojs')).toMatchObject({
      ok: false,
      code: 'NOT_A_REPO',
    });
  });
  it.each([
    'https://github.com/orgs/foo',
    'https://github.com/settings/profile',
    'https://github.com/marketplace/actions',
    'https://github.com/topics/node',
    'https://github.com/sponsors/x',
    'https://github.com/../b',
    'https://github.com/a/..',
    'https://github.com@evil.com/a/b',
    'https://github.com.evil.com/a/b',
    'https://evil.com/github.com/a/b',
    'https://github.com/a/b%2Fc',
    'http://github.com/a/b',
    'https://github.com/a/b/blob/main/x.ts',
  ])('rejects %s', (u) => {
    expect(parseGithubUrl(u).ok).toBe(false);
  });
  it('still prefers the PR form', () => {
    expect(parseGithubUrl('https://github.com/a/b/pull/7')).toMatchObject({
      kind: 'pr',
      number: 7,
    });
  });
});
