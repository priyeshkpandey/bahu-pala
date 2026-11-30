// Proposes benchmark candidates for owner approval (DECIDE-6). Writes benchmark/prs.candidate.json with approved=false.
//   GITHUB_TOKEN=... npx tsx scripts/discover-benchmark-prs.ts
// AI-assisted PRs: merged public PRs with agent branch prefixes (claude/, copilot/, codex/), an agent author, or a
// "Generated with ... Claude Code" note in the body. Non-AI PRs: merged PRs from the SAME repos in the same window whose
// author is a person and which show no AI signal. Caps: <= 4 AI PRs per repo, 1-100 changed files.
import { writeFileSync } from 'node:fs';

const token = process.env.GITHUB_TOKEN;
if (!token) throw new Error('GITHUB_TOKEN required');
const H = {
  Authorization: `Bearer ${token}`,
  Accept: 'application/vnd.github+json',
  'User-Agent': 'bahu-pala-bench',
};
const get = async (path: string, q: Record<string, string> = {}, attempt = 0): Promise<any> => {
  const r = await fetch(`https://api.github.com${path}?${new URLSearchParams(q)}`, { headers: H });
  if (r.status === 403 && attempt < 3) {
    // Search is limited to 30 requests/minute and has secondary limits: wait and retry.
    await new Promise((res) =>
      setTimeout(res, (Number(r.headers.get('retry-after')) || 65) * 1000),
    );
    return get(path, q, attempt + 1);
  }
  if (!r.ok) throw new Error(`${path} ${r.status} ${(await r.text()).slice(0, 200)}`);
  return (await r.json()) as any;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const since = new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10);
const AI_QUERIES = [
  `is:pr is:merged merged:>=${since} head:claude/`,
  `is:pr is:merged merged:>=${since} head:copilot/`,
  `is:pr is:merged merged:>=${since} head:codex/`,
  `is:pr is:merged merged:>=${since} author:app/copilot-swe-agent`,
  `is:pr is:merged merged:>=${since} in:body "Generated with Claude Code"`,
];
const TARGET = 150;
const PER_REPO = 4;

import { existsSync, readFileSync } from 'node:fs';

const cached = existsSync('benchmark/.ai-cache.json')
  ? (JSON.parse(readFileSync('benchmark/.ai-cache.json', 'utf8')) as Array<{
      url: string;
      repo: string;
      merged: string;
    }>)
  : null;
const ai: Array<{ url: string; repo: string; merged: string }> = [];
const perRepo = new Map<string, number>();
for (const q of cached ? [] : AI_QUERIES) {
  for (let page = 1; page <= 3 && ai.length < TARGET; page++) {
    const res = await get('/search/issues', {
      q,
      per_page: '50',
      page: String(page),
      sort: 'updated',
    });
    for (const it of res.items as any[]) {
      const repo = String(it.repository_url).replace('https://api.github.com/repos/', '');
      if ((perRepo.get(repo) ?? 0) >= PER_REPO || ai.some((a) => a.url === it.html_url)) continue;
      perRepo.set(repo, (perRepo.get(repo) ?? 0) + 1);
      ai.push({ url: it.html_url, repo, merged: it.closed_at });
    }
    await sleep(4500); // search API: 30 requests/minute
  }
}
const good: typeof ai = cached ? [...cached] : [];
for (const a of cached ? [] : ai) {
  if (good.length >= TARGET) break;
  const [owner, repo] = a.repo.split('/');
  const n = a.url.split('/').pop();
  try {
    const pull = await get(`/repos/${owner}/${repo}/pulls/${n}`);
    if (
      pull.changed_files >= 1 &&
      pull.changed_files <= 100 &&
      !pull.base.repo.fork &&
      !pull.base.repo.archived
    )
      good.push(a);
  } catch {}
}

console.log(`ai candidates validated: ${good.length}`);
console.log(`ai candidates validated: ${good.length}`);
writeFileSync('benchmark/.ai-cache.json', JSON.stringify(good));
const repos = [...new Set(good.map((a) => a.repo))];
const other: Array<{ url: string; repo: string }> = [];
const want = 5; // up to 5 matched non-AI PRs per repo until the AI count is matched
const AI_HINT =
  /generated with|co-authored-by:.*(claude|copilot|codex|gemini|cursor)|\bclaude code\b|\bcopilot\b/i;
// Non-AI: same repos and window, listed via the core REST API (the search API has strict secondary limits).
for (const repo of repos) {
  if (other.length >= good.length) break;
  const [owner, name] = repo.split('/');
  try {
    const list = await get(`/repos/${owner}/${name}/pulls`, {
      state: 'closed',
      sort: 'updated',
      direction: 'desc',
      per_page: '40',
    });
    let taken = 0;
    for (const it of list as any[]) {
      if (taken >= want || other.length >= good.length) break;
      if (!it.merged_at || it.merged_at.slice(0, 10) < since || it.user?.type === 'Bot') continue;
      if (/^(claude|copilot|codex|cursor|jules|devin)\//i.test(it.head?.ref ?? '')) continue;
      const pull = await get(`/repos/${owner}/${name}/pulls/${it.number}`);
      if (
        pull.changed_files < 1 ||
        pull.changed_files > 100 ||
        AI_HINT.test(`${pull.body ?? ''} ${pull.title ?? ''}`)
      )
        continue;
      other.push({ url: it.html_url, repo });
      taken++;
    }
  } catch {}
}

const prs = [
  ...good.map((a) => ({ url: a.url, group: 'ai' as const })),
  ...other.map((o) => ({ url: o.url, group: 'other' as const })),
];
const header = {
  approved: false,
  generated: new Date().toISOString(),
  window: `merged since ${since} (90 days)`,
  ai_queries: AI_QUERIES,
  non_ai_rule:
    'same repos, same window, human author, no AI branch/author/body signal; dependency bots excluded',
  caps: { per_repo_ai: PER_REPO, files: '1-100', excludes: 'forks and archived repositories' },
  counts: { ai: good.length, other: other.length, repos: repos.length },
};
writeFileSync('benchmark/prs.candidate.json', `${JSON.stringify({ header, prs }, null, 1)}\n`);
console.log(
  JSON.stringify(header.counts),
  'wrote benchmark/prs.candidate.json (approved=false; copy to prs.json and set approved=true after owner approval)',
);
