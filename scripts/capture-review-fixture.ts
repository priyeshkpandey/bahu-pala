// Captures a real public PR (meta, files, commits, reviews, inline + issue comments) as a sanitized test fixture.
//   GITHUB_TOKEN=... npx tsx scripts/capture-review-fixture.ts owner/repo#123 [more...]
// Sanitizing: human logins become human-N and @mentions of humans become @human (bot logins stay: product names are
// needed to build adapters). Comment bodies are public text kept for tests only (fixtures, never production storage);
// bodies are truncated to 6000 chars and patches to 3000 chars so fixtures stay small.
import { writeFileSync } from 'node:fs';

const token = process.env.GITHUB_TOKEN;
if (!token) throw new Error('GITHUB_TOKEN required');
const H = {
  Authorization: `Bearer ${token}`,
  Accept: 'application/vnd.github+json',
  'User-Agent': 'bahu-pala-fixtures',
};
const get = async (path: string) => {
  const r = await fetch(`https://api.github.com${path}`, { headers: H });
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.json() as Promise<any>;
};

for (const spec of process.argv.slice(2)) {
  const m = /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(spec);
  if (!m) throw new Error(`bad spec ${spec}`);
  const [, owner, repo, n] = m;
  const base = `/repos/${owner}/${repo}`;
  const [pull, files, commits, reviews, inline, issue] = await Promise.all([
    get(`${base}/pulls/${n}`),
    get(`${base}/pulls/${n}/files?per_page=100`),
    get(`${base}/pulls/${n}/commits?per_page=100`),
    get(`${base}/pulls/${n}/reviews?per_page=100`),
    get(`${base}/pulls/${n}/comments?per_page=100`),
    get(`${base}/issues/${n}/comments?per_page=100`),
  ]);
  const aliases = new Map<string, string>();
  const who = (u: any) => {
    if (!u) return { login: 'ghost', type: 'User' };
    if (u.type === 'Bot') return { login: u.login, type: 'Bot' };
    if (!aliases.has(u.login)) aliases.set(u.login, `human-${aliases.size + 1}`);
    return { login: aliases.get(u.login)!, type: u.type };
  };
  const names = [
    pull.user,
    ...reviews.map((x: any) => x.user),
    ...inline.map((x: any) => x.user),
    ...issue.map((x: any) => x.user),
  ]
    .filter((u: any) => u && u.type !== 'Bot')
    .map((u: any) => u.login);
  for (const nme of names) who({ login: nme, type: 'User' });
  const clean = (s: string | null) => {
    let t = (s ?? '').slice(0, 6000);
    for (const [orig, alias] of aliases)
      t = t.split(`@${orig}`).join('@human').split(orig).join(alias);
    // Real email addresses only (alphabetic TLD): package specs like `pkg@1.2.3` and `@scope/name@4.0` stay intact.
    return t.replace(
      /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g,
      'email@example.invalid',
    );
  };
  const out = {
    source: spec,
    pull: {
      number: pull.number,
      title: pull.title,
      body: clean(pull.body),
      user: who(pull.user),
      head: { sha: pull.head.sha, ref: pull.head.ref },
      base: { ref: pull.base.ref },
      comments: pull.comments,
      review_comments: pull.review_comments,
      changed_files: pull.changed_files,
      draft: pull.draft,
    },
    files: files.slice(0, 25).map((f: any) => ({
      filename: f.filename,
      status: f.status,
      additions: f.additions,
      deletions: f.deletions,
      patch: f.patch ? String(f.patch).slice(0, 3000) : undefined,
    })),
    commits: commits
      .slice(0, 20)
      .map((c: any) => ({ message: clean(c.commit.message), author: who(c.author) })),
    reviews: reviews.map((x: any) => ({
      id: x.id,
      user: who(x.user),
      state: x.state,
      body: clean(x.body),
      commit_id: x.commit_id,
      author_association: x.author_association,
    })),
    inline: inline.map((x: any) => ({
      id: x.id,
      user: who(x.user),
      author_association: x.author_association,
      path: x.path,
      line: x.line,
      original_line: x.original_line,
      position: x.position,
      commit_id: x.commit_id,
      in_reply_to_id: x.in_reply_to_id ?? null,
      html_url: x.html_url,
      body: clean(x.body),
    })),
    issue: issue.map((x: any) => ({
      id: x.id,
      user: who(x.user),
      author_association: x.author_association,
      html_url: x.html_url,
      body: clean(x.body),
    })),
  };
  const file = `tests/fixtures/reviews/${owner}__${repo}__${n}.json`;
  writeFileSync(file, `${JSON.stringify(out, null, 1)}\n`);
  console.log(
    file,
    `reviews=${out.reviews.length} inline=${out.inline.length} issue=${out.issue.length}`,
    [...new Set([...out.reviews, ...out.inline, ...out.issue].map((x: any) => x.user.login))].join(
      ',',
    ),
  );
}
