import { LLM } from '../config.ts';
import type { Store } from '../store/store.ts';
import { cacheKey } from './prepare.ts';
import { PROMPT_VERSION } from './prompt.ts';
import {
  type CompareInput,
  type CompareLLM,
  LlmError,
  type LlmOutcome,
  type LlmResult,
  OutputSchema,
} from './types.ts';

export interface LlmConfig {
  enabled: boolean;
  chain: string[];
  sampleRate: number;
  dailyBudgetUsd: number;
  monthlyBudgetUsd: number;
}

/** Flags live in Firestore (`flags`): disabled by default until the owner approves a chain (DECIDE-11). */
export async function loadLlmConfig(store: Store): Promise<LlmConfig> {
  const f = await store.getFlags().catch(() => ({}) as Record<string, unknown>);
  const n = (v: unknown, d: number) =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : d;
  return {
    enabled: f.LLM_ENABLED === true,
    chain: Array.isArray(f.LLM_CHAIN)
      ? (f.LLM_CHAIN as unknown[]).filter((x): x is string => typeof x === 'string')
      : [],
    sampleRate: Math.min(1, n(f.LLM_SAMPLE_RATE, 1)),
    dailyBudgetUsd: n(f.LLM_DAILY_BUDGET_USD, LLM.defaultDailyBudgetUsd),
    monthlyBudgetUsd: n(f.LLM_MONTHLY_BUDGET_USD, LLM.defaultMonthlyBudgetUsd),
  };
}

export interface RouterDeps {
  store: Store;
  emit: (
    name: string,
    props: Record<string, unknown>,
    extra?: { report_id?: string; synthetic?: boolean },
  ) => void;
  now: () => number;
  /** Resolves a chain entry (`anthropic:<model>` | `fireworks:<slug>`) to an implementation, or undefined (e.g. no key). */
  resolve: (name: string) => CompareLLM | undefined;
  random?: () => number;
}

interface Breaker {
  fails: number;
  openUntil: number;
}

export interface RouterRun {
  result: LlmResult | null;
  cacheHit: boolean;
  outcomes: Array<{ provider: string; outcome: LlmOutcome }>;
}

const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);
const price = (name: string) => LLM.prices[name] ?? { in: 1, out: 4 }; // unknown model: conservative estimate

/** Chain router: provider order from config; per-provider circuit breaker; one retry on transient errors; budget guard; cache. */
export class LlmRouter {
  private breakers = new Map<string, Breaker>();
  private active = 0;
  private waiters: Array<() => void> = [];

  constructor(private readonly d: RouterDeps) {}

  private async acquire(): Promise<void> {
    if (this.active < LLM.concurrency) {
      this.active++;
      return;
    }
    await new Promise<void>((r) => this.waiters.push(r));
    this.active++;
  }
  private release(): void {
    this.active--;
    this.waiters.shift()?.();
  }

  breakerState(provider: string) {
    const b = this.breakers.get(provider);
    return { fails: b?.fails ?? 0, open: (b?.openUntil ?? 0) > this.d.now() };
  }

  /** Budget guard. On exhaustion the feature auto-disables (admin sees it in the LLM panel and Cost view). */
  private async budgetOk(cfg: LlmConfig): Promise<boolean> {
    const t = this.d.now();
    const day = await this.d.store.getLlmUsage(isoDay(t));
    const month = await this.d.store.getLlmUsage(`month-${isoDay(t).slice(0, 7)}`);
    const over =
      day.cost_micro_usd / 1e6 >= cfg.dailyBudgetUsd
        ? 'daily'
        : month.cost_micro_usd / 1e6 >= cfg.monthlyBudgetUsd
          ? 'monthly'
          : null;
    if (!over) return true;
    if (over === 'monthly') await this.d.store.setFlag('LLM_ENABLED', false).catch(() => {}); // monthly cap: stay off until an admin re-enables
    this.d.emit('llm_budget_exhausted', { scope: over });
    return false;
  }

  private async record(
    provider: string,
    r: LlmResult | null,
    failed: boolean,
    fellBack: boolean,
  ): Promise<number> {
    const t = this.d.now();
    const p = price(`${provider}`);
    const cost = r ? Math.round(r.inTokens * p.in + r.outTokens * p.out) : 0; // $/MTok * tokens = micro-dollars
    const delta = {
      calls: 1,
      in_tokens: r?.inTokens ?? 0,
      out_tokens: r?.outTokens ?? 0,
      cost_micro_usd: cost,
      failures: failed ? 1 : 0,
      fallbacks: fellBack ? 1 : 0,
    };
    await Promise.all([
      this.d.store.addLlmUsage(isoDay(t), delta),
      this.d.store.addLlmUsage(`month-${isoDay(t).slice(0, 7)}`, delta),
    ]).catch(() => {});
    return cost;
  }

  async run(
    input: CompareInput,
    cfg: LlmConfig,
    ctx: { reportId?: string } = {},
  ): Promise<RouterRun> {
    const run: RouterRun = { result: null, cacheHit: false, outcomes: [] };
    if (!cfg.enabled || cfg.chain.length === 0) return run;
    if ((this.d.random ?? Math.random)() >= cfg.sampleRate) return run;

    // cache first (output only), for any model in the chain
    for (const name of cfg.chain) {
      const hit = await this.d.store
        .getLlmCache(cacheKey(PROMPT_VERSION, name, input))
        .catch(() => undefined);
      const parsed = hit ? OutputSchema.safeParse(hit.output) : undefined;
      if (hit && parsed?.success) {
        this.d.emit(
          'llm_call',
          {
            provider: hit.provider,
            model: hit.model,
            prompt_version: hit.promptVersion,
            in_tokens: 0,
            out_tokens: 0,
            latency_ms: 0,
            cost_usd_est: 0,
            outcome: 'ok',
            cache_hit: true,
            fallback_to: null,
          },
          { report_id: ctx.reportId },
        );
        return {
          result: {
            output: parsed.data,
            provider: hit.provider,
            model: hit.model,
            inTokens: 0,
            outTokens: 0,
            latencyMs: 0,
          },
          cacheHit: true,
          outcomes: [{ provider: name, outcome: 'ok' }],
        };
      }
    }

    await this.acquire();
    try {
      for (let i = 0; i < cfg.chain.length; i++) {
        const name = cfg.chain[i] as string;
        const impl = this.d.resolve(name);
        const next = cfg.chain[i + 1] ?? null;
        const log = (outcome: LlmOutcome, r?: LlmResult, cost = 0) => {
          run.outcomes.push({ provider: name, outcome });
          const [provider = '', model = ''] = name.split(':');
          this.d.emit(
            'llm_call',
            {
              provider,
              model,
              prompt_version: PROMPT_VERSION,
              in_tokens: r?.inTokens ?? 0,
              out_tokens: r?.outTokens ?? 0,
              latency_ms: r?.latencyMs ?? 0,
              cost_usd_est: cost / 1e6,
              outcome,
              cache_hit: false,
              fallback_to: outcome === 'ok' ? null : next,
            },
            { report_id: ctx.reportId },
          );
        };
        if (!impl) {
          log('disabled');
          continue;
        }
        if (this.breakerState(name).open) {
          log('breaker');
          continue;
        }
        if (!(await this.budgetOk(cfg))) {
          log('budget');
          return run; // budget is global: no provider may spend
        }
        let attempt = 0;
        for (;;) {
          try {
            const res = await impl.classifyAndMatch(input, { timeoutMs: LLM.timeoutMs });
            this.breakers.set(name, { fails: 0, openUntil: 0 });
            const cost = await this.record(name, res, false, i > 0);
            await this.d.store
              .putLlmCache(
                cacheKey(PROMPT_VERSION, name, input),
                {
                  output: res.output,
                  provider: res.provider,
                  model: res.model,
                  promptVersion: PROMPT_VERSION,
                },
                LLM.cacheTtlMs,
              )
              .catch(() => {});
            log('ok', res, cost);
            run.result = res;
            return run;
          } catch (e) {
            const kind = e instanceof LlmError ? e.kind : 'http';
            const retryable =
              kind === 'rate_limited' ||
              kind === 'timeout' ||
              (kind === 'http' && /http 5\d\d/.test((e as Error).message));
            if (retryable && attempt === 0) {
              attempt++;
              await new Promise((r) =>
                setTimeout(r, 300 + Math.floor((this.d.random ?? Math.random)() * 500)),
              );
              continue;
            }
            const b = this.breakers.get(name) ?? { fails: 0, openUntil: 0 };
            b.fails++;
            if (b.fails >= LLM.breakerFailures) {
              b.openUntil = this.d.now() + LLM.breakerOpenMs;
              b.fails = 0;
            }
            this.breakers.set(name, b);
            await this.record(name, null, true, false);
            log(kind);
            break; // next provider in the chain
          }
        }
      }
      return run; // chain exhausted: caller keeps the heuristic result
    } finally {
      this.release();
    }
  }
}
