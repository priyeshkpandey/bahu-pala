import { appendFileSync, readFileSync } from 'node:fs';
import { analyzePr } from '../../src/core/analyze.ts';
import { extractDependencies } from '../../src/core/extract-deps.ts';
import { renderMarkdown } from '../../src/core/render-markdown.ts';
import type { Band, PrInput, Report } from '../../src/core/types.ts';
import { createGithubClient } from '../../src/server/integrations/github.ts';
import { createRegistryClient } from '../../src/server/integrations/registries.ts';
import { MemoryStore } from '../../src/server/store/memory.ts';

export const MARKER = '<!-- bahu-pala:risk-gate -->';
const SITE = 'https://bahu-pala-32odgqwzbq-uc.a.run.app';
const MAX_COMMENT = 60_000;
const BANDS: Band[] = ['Low', 'Moderate', 'High', 'Critical'];

export interface RunOptions {
  env: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  now?: () => number;
  log?: (line: string) => void;
}

export interface RunResult {
  report?: Report;
  markdown?: string;
  commented: boolean;
  failed: boolean;
}

const input = (env: RunOptions['env'], name: string, def = ''): string =>
  (env[`INPUT_${name.toUpperCase()}`] ?? def).trim();

/** True when the band is at or above the `fail-on` threshold. */
export function shouldFail(band: Band, failOn: string): boolean {
  const i = BANDS.findIndex((b) => b.toLowerCase() === failOn.toLowerCase());
  return i >= 0 && BANDS.indexOf(band) >= i;
}

export function buildComment(report: Report, ref: { owner: string; repo: string; number: number }) {
  let body = renderMarkdown(report, ref);
  body += `\n\n---\n<sub>Deterministic analysis by [PR Risk Gate](${SITE}) · [How scores work](${SITE}/methodology) · no AI model scored this PR and no code left this runner.</sub>\n${MARKER}`;
  if (body.length > MAX_COMMENT)
    body = `${body.slice(0, MAX_COMMENT - 200)}\n\n_…truncated. See the job summary for the full report._\n${MARKER}`;
  return body;
}

function prNumber(env: RunOptions['env']): number {
  const explicit = Number(input(env, 'pr-number'));
  if (Number.isInteger(explicit) && explicit > 0) return explicit;
  const path = env.GITHUB_EVENT_PATH;
  if (path) {
    try {
      const ev = JSON.parse(readFileSync(path, 'utf8')) as { pull_request?: { number?: number } };
      if (ev.pull_request?.number) return ev.pull_request.number;
    } catch {
      // fall through
    }
  }
  throw new Error('No pull request found. Run on pull_request events or pass the pr-number input.');
}

async function upsertComment(
  doFetch: typeof fetch,
  token: string,
  ref: { owner: string; repo: string; number: number },
  body: string,
): Promise<void> {
  const base = `https://api.github.com/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/issues`;
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'bahu-pala-action',
    'Content-Type': 'application/json',
  };
  let existing: number | undefined;
  for (let page = 1; page <= 5 && existing === undefined; page++) {
    const res = await doFetch(`${base}/${ref.number}/comments?per_page=100&page=${page}`, {
      headers,
    });
    if (!res.ok) throw new Error(`listing comments failed (${res.status})`);
    const list = (await res.json()) as { id: number; body?: string }[];
    existing = list.find((c) => typeof c.body === 'string' && c.body.includes(MARKER))?.id;
    if (list.length < 100) break;
  }
  const res = existing
    ? await doFetch(`${base}/comments/${existing}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ body }),
      })
    : await doFetch(`${base}/${ref.number}/comments`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ body }),
      });
  if (!res.ok) throw new Error(`writing the comment failed (${res.status})`);
}

/**
 * Runs the analysis inside the user's runner. Only reads the PR through the GitHub API (never checks out or
 * executes PR code), keeps nothing, and sends nothing to us. Failures never block the PR (only `fail-on` can).
 */
export async function run(opts: RunOptions): Promise<RunResult> {
  const { env } = opts;
  const log = opts.log ?? (() => {});
  const doFetch = opts.fetchImpl ?? fetch;
  const token = input(env, 'github-token') || env.GITHUB_TOKEN || '';
  const [owner, repo] = (env.GITHUB_REPOSITORY ?? '').split('/');
  if (!owner || !repo) throw new Error('GITHUB_REPOSITORY is not set.');
  const ref = { owner, repo, number: prNumber(env) };

  const store = new MemoryStore();
  const github = createGithubClient({
    token,
    store,
    fetchImpl: doFetch,
    timeoutMs: 20_000,
  });
  const pull = await github.getPull(ref);
  const [{ files, partial }, commits] = await Promise.all([
    github.getFiles(ref, pull.changedFiles),
    github.getCommits(ref),
  ]);
  const prInput: PrInput = { meta: pull.meta, body: pull.body, files, commits, partial };
  const registry =
    input(env, 'registry-checks', 'true') === 'false'
      ? {}
      : await createRegistryClient({ store, fetchImpl: doFetch }).lookup(
          extractDependencies(prInput),
        );
  const report = analyzePr(prInput, { registry, now: (opts.now ?? Date.now)() });
  const markdown = buildComment(report, ref);
  log(`Risk ${report.score}/100 (${report.band}), ${report.findings.length} findings`);

  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
  if (env.GITHUB_OUTPUT)
    appendFileSync(
      env.GITHUB_OUTPUT,
      `score=${report.score}\nband=${report.band}\nfindings=${report.findings.length}\n`,
    );

  let commented = false;
  if (input(env, 'comment', 'true') !== 'false') {
    try {
      await upsertComment(doFetch, token, ref, markdown);
      commented = true;
    } catch (e) {
      // Typical on fork PRs (read-only token). The job summary above still has the report.
      log(
        `::warning::Could not post the PR comment (${(e as Error).message}). See the job summary.`,
      );
    }
  }
  return {
    report,
    markdown,
    commented,
    failed: shouldFail(report.band, input(env, 'fail-on', 'none')),
  };
}
