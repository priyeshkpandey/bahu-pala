// Builds the benchmark baseline (aggregates only) by running the SAME engine over a fixed, owner-approved PR list.
//   GITHUB_TOKEN=... npx tsx scripts/build-benchmark-corpus.ts                 -> writes benchmark/corpus-stats.json
//   ... --upload                                                              -> also writes Firestore publicStats/baseline (needs ADC)
//   npx tsx scripts/build-benchmark-corpus.ts --stub                          -> writes a DEV-ONLY stub (never uploadable)
// Refuses to run unless benchmark/prs.json has header.approved === true (DECIDE-6). Output has no repo/owner/author/package names.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { analyzePr } from '../src/core/analyze.ts';
import { extractDependencies } from '../src/core/extract-deps.ts';
import { parseGithubUrl } from '../src/core/parse-url.ts';
import type { PrInput } from '../src/core/types.ts';
import { createGithubClient } from '../src/server/integrations/github.ts';
import { createRegistryClient } from '../src/server/integrations/registries.ts';
import type { CorpusEntry } from '../src/server/stats/corpus.ts';
import { aggregateCorpus } from '../src/server/stats/corpus.ts';
import { MemoryStore } from '../src/server/store/memory.ts';

const args = process.argv.slice(2);
const dateLabel = new Date().toLocaleString('en-US', { month: 'short', year: 'numeric' });

if (args.includes('--stub')) {
  const stub = {
    generated_at: new Date().toISOString(),
    basis: 'development stub (not real data)',
    stub: true,
    tiles: {
      S1: { value: { ai_pct: 30, other_pct: 18, n_ai: 150, n_other: 150 }, n: 150, window: 'stub' },
      S2: { value: { median_pct: 60, n: 280 }, n: 280, window: 'stub' },
      S5: {
        value: {
          median: 30,
          median_ai: 42,
          median_other: 26,
          hist: [90, 60, 50, 40, 25, 15, 10, 5, 3, 2],
        },
        n: 300,
        window: 'stub',
      },
    },
  };
  writeFileSync('benchmark/corpus-stats.stub.json', `${JSON.stringify(stub, null, 2)}\n`);
  console.log('wrote benchmark/corpus-stats.stub.json (dev only; --upload refuses stubs)');
  process.exit(0);
}

const list = JSON.parse(readFileSync('benchmark/prs.json', 'utf8')) as {
  header: { approved?: boolean };
  prs: Array<{ url: string; group: 'ai' | 'other' }>;
};
if (list.header.approved !== true)
  throw new Error(
    'benchmark/prs.json is not approved (DECIDE-6): set header.approved = true after the owner approves the composition',
  );
const token = process.env.GITHUB_TOKEN;
if (!token) throw new Error('GITHUB_TOKEN required');

const store = new MemoryStore();
const github = createGithubClient({ token, store });
const registry = createRegistryClient({ store });
const entries: CorpusEntry[] = [];
let failed = 0;
const queue = [...list.prs];
const worker = async () => {
  for (let item = queue.shift(); item; item = queue.shift()) {
    try {
      const p = parseGithubUrl(item.url);
      if (!p.ok || p.kind !== 'pr') throw new Error('bad url');
      const ref = { owner: p.owner, repo: p.repo, number: p.number };
      const pull = await github.getPull(ref);
      const [{ files, partial }, commits] = await Promise.all([
        github.getFiles(ref, pull.changedFiles),
        github.getCommits(ref),
      ]);
      const input: PrInput = { meta: pull.meta, body: pull.body, files, commits, partial };
      const reg = await registry.lookup(extractDependencies(input));
      entries.push({
        ai: item.group === 'ai',
        report: analyzePr(input, { registry: reg, now: Date.now() }),
      });
    } catch {
      failed++;
    }
    if ((entries.length + failed) % 25 === 0)
      console.log(`progress ${entries.length + failed}/${list.prs.length} (failed ${failed})`);
    await new Promise((r) => setTimeout(r, 250));
  }
};
await Promise.all([worker(), worker()]);

const doc = aggregateCorpus(entries, dateLabel);
writeFileSync(
  'benchmark/corpus-stats.json',
  `${JSON.stringify({ ...doc, composition: { ai: entries.filter((e) => e.ai).length, other: entries.filter((e) => !e.ai).length, failed } }, null, 2)}\n`,
);
console.log(`analyzed ${entries.length} PRs (failed ${failed}); wrote benchmark/corpus-stats.json`);

if (args.includes('--upload')) {
  if (
    existsSync('benchmark/corpus-stats.stub.json') &&
    JSON.parse(readFileSync('benchmark/corpus-stats.json', 'utf8')).stub
  )
    throw new Error('refusing to upload a stub');
  const { FirestoreStore } = await import('../src/server/store/firestore.ts');
  await new FirestoreStore().putStatsDoc('baseline', doc as unknown as Record<string, unknown>);
  console.log('uploaded publicStats/baseline');
}
