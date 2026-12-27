import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MARKER, run, shouldFail } from '../../action/src/run.ts';
import { fakeNet, json, serveFixture } from '../server/fakes.ts';

function setup(fixtureName = 'pull-5671') {
  const net = fakeNet();
  serveFixture(net, 'honojs', 'hono', 5671, fixtureName);
  const dir = mkdtempSync(join(tmpdir(), 'action-'));
  const event = join(dir, 'event.json');
  writeFileSync(event, JSON.stringify({ pull_request: { number: 5671 } }));
  const summary = join(dir, 'summary.md');
  const output = join(dir, 'output.txt');
  writeFileSync(summary, '');
  writeFileSync(output, '');
  const posted: { method: string; url: string; body?: string }[] = [];
  const base = net.fetch;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname.includes('/issues/')) {
      posted.push({
        method: init?.method ?? 'GET',
        url: url.pathname,
        body: String(init?.body ?? ''),
      });
      if ((init?.method ?? 'GET') === 'GET') return json([]);
      return json({ id: 1 }, { status: 201 });
    }
    return base(input, init);
  }) as typeof fetch;
  const env = {
    GITHUB_REPOSITORY: 'honojs/hono',
    GITHUB_EVENT_PATH: event,
    GITHUB_STEP_SUMMARY: summary,
    GITHUB_OUTPUT: output,
    'INPUT_GITHUB-TOKEN': 'tok',
    'INPUT_REGISTRY-CHECKS': 'false',
  } as Record<string, string>;
  return { env, fetchImpl, posted, summary, output, net };
}

describe('action run', () => {
  it('analyzes the PR, posts one marked comment, writes summary and outputs', async () => {
    const s = setup();
    const r = await run({
      env: s.env,
      fetchImpl: s.fetchImpl,
      now: () => Date.parse('2026-11-30T12:00:00Z'),
    });
    expect(r.report?.score).toBeGreaterThanOrEqual(0);
    expect(r.commented).toBe(true);
    const post = s.posted.find((p) => p.method === 'POST');
    expect(post?.body).toContain(MARKER);
    expect(post?.body).toContain('PR Risk Gate');
    expect(readFileSync(s.summary, 'utf8')).toContain('Review first');
    expect(readFileSync(s.output, 'utf8')).toMatch(/score=\d+\nband=\w+\nfindings=\d+/);
    expect(r.failed).toBe(false);
  });

  it('updates the existing comment instead of adding a new one', async () => {
    const s = setup();
    const base = s.fetchImpl;
    const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/issues/5671/comments') && (init?.method ?? 'GET') === 'GET')
        return json([{ id: 77, body: `old ${MARKER}` }]);
      if (url.pathname.endsWith('/issues/comments/77')) {
        s.posted.push({ method: init?.method ?? '', url: url.pathname });
        return json({ id: 77 });
      }
      return base(input, init);
    }) as typeof fetch;
    const r = await run({ env: s.env, fetchImpl: f });
    expect(r.commented).toBe(true);
    expect(s.posted.some((p) => p.method === 'PATCH' && p.url.endsWith('/comments/77'))).toBe(true);
    expect(s.posted.some((p) => p.method === 'POST')).toBe(false);
  });

  it('degrades to the job summary when the token cannot comment (fork PRs)', async () => {
    const s = setup();
    const base = s.fetchImpl;
    const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (new URL(String(input)).pathname.includes('/issues/') && init?.method === 'POST')
        return json({ message: 'Resource not accessible by integration' }, { status: 403 });
      return base(input, init);
    }) as typeof fetch;
    const lines: string[] = [];
    const r = await run({ env: s.env, fetchImpl: f, log: (l) => lines.push(l) });
    expect(r.commented).toBe(false);
    expect(lines.join('\n')).toContain('::warning::');
    expect(readFileSync(s.summary, 'utf8').length).toBeGreaterThan(50);
  });

  it('comment=false posts nothing; no registry calls when registry-checks=false', async () => {
    const s = setup();
    const r = await run({ env: { ...s.env, INPUT_COMMENT: 'false' }, fetchImpl: s.fetchImpl });
    expect(r.commented).toBe(false);
    expect(s.posted).toHaveLength(0);
    expect(s.net.calls.some((c) => c.includes('registry.npmjs.org'))).toBe(false);
  });

  it('fails loudly without a PR number, and honours fail-on', async () => {
    const s = setup();
    await expect(
      run({ env: { ...s.env, GITHUB_EVENT_PATH: '/nope' }, fetchImpl: s.fetchImpl }),
    ).rejects.toThrow(/pull request/i);
    expect(shouldFail('High', 'high')).toBe(true);
    expect(shouldFail('Moderate', 'high')).toBe(false);
    expect(shouldFail('Critical', 'none')).toBe(false);
    expect(shouldFail('Low', 'moderate')).toBe(false);
  });
});
