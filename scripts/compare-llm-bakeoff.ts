/**
 * Bake-off for the comparison LLM chain (Phase 5c, DECIDE-11). Runs each candidate over the golden set built from the real
 * fixtures in tests/fixtures/reviews and scores it against hand labels (scripts/bakeoff-golden.json), next to the heuristic.
 *
 *   npx tsx scripts/compare-llm-bakeoff.ts --dump            # print cases (ids, findings, comments) for labelling
 *   npx tsx scripts/compare-llm-bakeoff.ts --run --cap 5     # live calls; stops when estimated spend reaches the cap (USD)
 *
 * Keys come from env (ANTHROPIC_API_KEY / FIREWORKS_API_KEY); never printed. Inputs are PUBLIC PR comments, redacted by
 * prepareInput exactly as in production. Output: docs/compare-llm-bakeoff.md (aggregates only, no comment text).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { matchConfidence } from '../src/core/compare/match.ts';
import { normalizeComments } from '../src/core/compare/normalize.ts';
import { ourItems } from '../src/core/compare/quadrants.ts';
import type { NormalizedComment, OurItem } from '../src/core/compare/types.ts';
import { createAnthropicLlm } from '../src/server/compare-llm/anthropic.ts';
import { createFireworksLlm } from '../src/server/compare-llm/fireworks.ts';
import { type Prepared, prepareInput } from '../src/server/compare-llm/prepare.ts';
import type { CompareLLM } from '../src/server/compare-llm/types.ts';
import { LLM } from '../src/server/config.ts';
import { loadFixtures } from '../tests/core/compare/fixtures.ts';
import { fakeNet, makeDeps, post, serveReviewFixture } from '../tests/server/fakes.ts';

interface Case {
  name: string;
  ours: OurItem[];
  findings: Array<{
    checkId: string;
    title: string;
    evidence: string;
    severity: string;
    file?: string;
    line?: number;
  }>;
  comments: NormalizedComment[];
  texts: Map<string, string>;
  prep: Prepared | null;
}

async function buildCases(): Promise<Case[]> {
  const out: Case[] = [];
  for (const f of loadFixtures()) {
    const [src] = f.name.split('__');
    const [owner, repo, n] = f.raw.source ? [...String(f.raw.source).split(/[/#]/)] : [src, '', ''];
    const net = fakeNet();
    serveReviewFixture(net, owner as string, repo as string, Number(n), f.name);
    const { app, store } = makeDeps(net);
    const res = (await (
      await post(app, `https://github.com/${owner}/${repo}/pull/${n}`)
    ).json()) as { id: string };
    const stored = (await store.getReport(res.id)) as { report: { findings: any[] } } | undefined;
    if (!stored) continue;
    const findings = stored.report.findings.map((x: any) => ({
      checkId: x.checkId,
      title: x.title,
      evidence: x.evidence,
      severity: x.severity,
      file: x.file,
      line: x.line,
    }));
    const ours = ourItems(findings);
    const { comments, texts } = normalizeComments(f.bundle, {
      prAuthor: f.prAuthor,
      headSha: f.headSha,
      withText: true,
    });
    out.push({
      name: f.name,
      ours,
      findings,
      comments,
      texts,
      prep: prepareInput(ours, findings, comments, texts),
    });
  }
  return out;
}

type Gold = Record<
  string,
  Record<string, { substantive: boolean; category?: string; matches?: string[] }>
>;
const goldPath = new URL('./bakeoff-golden.json', import.meta.url);

function score(
  cases: Case[],
  gold: Gold,
  predict: (
    c: Case,
  ) => Map<string, { substantive: boolean; category: string; matches: Set<string> }> | null,
) {
  let tp = 0,
    fp = 0,
    fn = 0,
    catOk = 0,
    catN = 0,
    subOk = 0,
    subN = 0,
    failed = 0;
  for (const c of cases) {
    if (!c.prep) continue; // nothing to ask the model (no substantive comments)
    const g = gold[c.name] ?? {};
    const p = predict(c);
    if (!p) {
      failed++;
      continue;
    }
    for (const cm of c.comments) {
      const gl = g[cm.key];
      if (!gl) continue;
      const pr = p.get(cm.key);
      subN++;
      if ((pr?.substantive ?? false) === gl.substantive) subOk++;
      if (gl.substantive && gl.category) {
        catN++;
        if (pr?.category === gl.category) catOk++;
      }
      const truth = new Set(gl.matches ?? []);
      const pred = pr?.substantive ? pr.matches : new Set<string>();
      for (const k of pred) truth.has(k) ? tp++ : fp++;
      for (const k of truth) if (!pred.has(k)) fn++;
    }
  }
  const prec = tp + fp ? tp / (tp + fp) : 1;
  const rec = tp + fn ? tp / (tp + fn) : 1;
  const f1 = prec + rec ? (2 * prec * rec) / (prec + rec) : 0;
  return {
    f1,
    prec,
    rec,
    category_acc: catN ? catOk / catN : 0,
    substantive_acc: subN ? subOk / subN : 0,
    tp,
    fp,
    fn,
    failed_cases: failed,
  };
}

const heuristicPredict = (c: Case) => {
  const m = new Map<string, { substantive: boolean; category: string; matches: Set<string> }>();
  for (const cm of c.comments) {
    const matches = new Set<string>();
    for (const o of c.ours) {
      const x = matchConfidence(o, cm);
      if (x === 'strong' || x === 'medium') matches.add(o.key);
    }
    m.set(cm.key, { substantive: true, category: cm.category, matches });
  }
  return m;
};

const cost = (name: string, i: number, o: number) => {
  const p = LLM.prices[name] ?? { in: 1, out: 4 };
  return (i * p.in + o * p.out) / 1e6;
};

async function main() {
  const args = process.argv.slice(2);
  const cases = await buildCases();
  if (args.includes('--dump')) {
    for (const c of cases) {
      console.log(`\n=== ${c.name}`);
      for (const o of c.ours) console.log(`  OURS ${o.key} [${o.severity}]`);
      for (const [id, key] of c.prep?.commentKeys ?? []) {
        const cm = c.comments.find((x) => x.key === key)!;
        console.log(
          `  ${key} ${cm.reviewerClass}${cm.outdated ? ' outdated' : ''} ${cm.path ?? '-'}:${cm.line ?? '-'} heur=${cm.category}/${cm.severity} :: ${(c.texts.get(key) ?? '').replace(/\s+/g, ' ').slice(0, 220)}`,
        );
        void id;
      }
    }
    return;
  }
  if (!args.includes('--run')) return console.log('use --dump or --run [--cap USD]');
  const cap = Number(args[args.indexOf('--cap') + 1] ?? 5);
  const gold = JSON.parse(readFileSync(goldPath, 'utf8')) as Gold;
  const cands = (
    JSON.parse(
      readFileSync(new URL('./bakeoff-candidates.json', import.meta.url), 'utf8'),
    ) as string[]
  ).filter((n) => !process.env.ONLY || n.includes(process.env.ONLY));
  const rows: Array<Record<string, unknown>> = [
    {
      model: 'heuristic',
      ...score(cases, gold, heuristicPredict),
      cost_usd: 0,
      p50_ms: 0,
      p95_ms: 0,
    },
  ];
  let spent = 0;
  for (const name of cands) {
    const [prov, slug] = name.split(':') as [string, string];
    const key =
      prov === 'anthropic' ? process.env.ANTHROPIC_API_KEY : process.env.FIREWORKS_API_KEY;
    if (!key) {
      console.log(`skip ${name}: no key`);
      continue;
    }
    const llm: CompareLLM =
      prov === 'anthropic'
        ? createAnthropicLlm({ apiKey: key, model: slug })
        : createFireworksLlm({ apiKey: key, slug });
    const lat: number[] = [];
    let modelCost = 0;
    const preds = new Map<string, ReturnType<typeof heuristicPredict> | null>();
    for (const c of cases) {
      if (!c.prep) continue;
      if (spent >= cap) {
        console.log(`cap $${cap} reached; stopping`);
        break;
      }
      try {
        const r = await llm.classifyAndMatch(c.prep.input, { timeoutMs: LLM.timeoutMs * 2 });
        const k = cost(name, r.inTokens, r.outTokens);
        spent += k;
        modelCost += k;
        lat.push(r.latencyMs);
        // Score the model's RAW judgement (before code caps): the caps are deterministic and shared by every model.
        const m = new Map<
          string,
          { substantive: boolean; category: string; matches: Set<string> }
        >();
        for (const e of r.output.comments) {
          const key = c.prep.commentKeys.get(e.comment_id);
          if (!key) continue;
          const same = new Set<string>();
          for (const x of e.matches) {
            const fk = c.prep.findingKeys.get(x.finding_id);
            if (fk && x.relation === 'same_issue') same.add(fk);
          }
          m.set(key, { substantive: e.substantive, category: e.category, matches: same });
        }
        preds.set(c.name, m);
      } catch (e) {
        preds.set(c.name, null);
        console.log(`  ${name} ${c.name}: ${(e as Error).message}`);
      }
    }
    lat.sort((a, b) => a - b);
    rows.push({
      model: name,
      ...score(cases, gold, (c) => preds.get(c.name) ?? null),
      cost_usd: Number(modelCost.toFixed(4)),
      p50_ms: lat[Math.floor(lat.length * 0.5)] ?? 0,
      p95_ms: lat[Math.floor(lat.length * 0.95)] ?? 0,
    });
    console.log(`done ${name}: spent so far $${spent.toFixed(3)}`);
  }
  const f = (x: unknown) =>
    typeof x === 'number' ? (x < 10 && !Number.isInteger(x) ? x.toFixed(3) : String(x)) : String(x);
  const head =
    '| model | F1 | precision | recall | category acc | substantive acc | failed cases | cost $ | p50 ms | p95 ms |\n|---|---|---|---|---|---|---|---|---|---|';
  const body = rows
    .map(
      (r) =>
        `| ${r.model} | ${f(r.f1)} | ${f(r.prec)} | ${f(r.rec)} | ${f(r.category_acc)} | ${f(r.substantive_acc)} | ${r.failed_cases} | ${r.cost_usd} | ${r.p50_ms} | ${r.p95_ms} |`,
    )
    .join('\n');
  const md = `# Comparison LLM bake-off\n\nRun ${new Date().toISOString().slice(0, 10)}, prompt \`${LLM.promptVersion}\`, ${cases.length} real PR fixtures, labelled by hand (build agent) from comment text; labels are in scripts/bakeoff-golden.json. Total spend ≈ $${spent.toFixed(3)} (cap $${cap}). Small, single-labeller set: treat differences under ~5 points as noise.\n\nMetric: F1 of comment→finding same_issue judgements (raw model output, before the deterministic location caps that apply to every model), plus category and substantive accuracy. Most golden comments match none of our PR-level findings, so F1 mostly measures false positives; category and substantive accuracy carry the signal.\n\n${head}\n${body}\n`;
  writeFileSync(new URL('../docs/compare-llm-bakeoff.md', import.meta.url), md);
  console.log(md);
}
void main();
