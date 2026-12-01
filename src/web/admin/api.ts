export interface Range {
  from: string;
  to: string;
  synthetic: boolean;
  device?: string;
  /** Reviewer comparison audit filters. */
  cls?: string;
  quadrant?: string;
  /** Comparison source: 'heuristic' (default) or 'llm'. */
  method?: string;
}
export interface ViewResponse {
  view: string;
  range: { from: string; to: string; synthetic: boolean };
  data: Record<string, Array<Record<string, unknown>>>;
  derived?: Record<
    string,
    { on_rate: number; off_rate: number; test: { z: number; p: number } | null }
  >;
}

let csrf = '';

export async function me(): Promise<{ login: string }> {
  const res = await fetch('/api/admin/me', { credentials: 'same-origin' });
  if (!res.ok) throw new Error('not signed in');
  const j = (await res.json()) as { login: string; csrf: string };
  csrf = j.csrf;
  return j;
}

const qs = (r: Range & { name?: string }) =>
  new URLSearchParams({
    from: r.from,
    to: r.to,
    synthetic: String(r.synthetic),
    ...(r.device ? { device: r.device } : {}),
    ...(r.cls ? { cls: r.cls } : {}),
    ...(r.quadrant ? { quadrant: r.quadrant } : {}),
    ...(r.method ? { method: r.method } : {}),
    ...(r.name ? { name: r.name } : {}),
  }).toString();

export async function view(name: string, r: Range): Promise<ViewResponse> {
  const res = await fetch(`/api/admin/view/${name}?${qs(r)}`, { credentials: 'same-origin' });
  if (!res.ok) throw new Error(`${res.status}`);
  return (await res.json()) as ViewResponse;
}

async function send(path: string, body: unknown): Promise<Response> {
  return fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', 'x-csrf': csrf },
    body: JSON.stringify(body),
  });
}

export const getFlags = async () =>
  (await fetch('/api/admin/flags', { credentials: 'same-origin' })).json() as Promise<{
    metrics_enabled: boolean;
    sample_rates: Record<string, number>;
  }>;
export const setFlags = (b: { metrics_enabled?: boolean; sample_rates?: Record<string, number> }) =>
  send('/api/admin/flags', b);
export const runRollup = (day?: string) => send('/api/admin/rollup', day ? { day } : {});

export async function exportCsv(r: Range, name: string): Promise<Blob> {
  const res = await fetch(`/api/admin/events.csv?${qs({ ...r, name })}`, {
    credentials: 'same-origin',
    headers: { 'x-csrf': csrf },
  });
  if (!res.ok) throw new Error(`${res.status}`);
  return res.blob();
}

export const getCalibration = async () =>
  (await (
    await fetch('/api/admin/compare/calibration', { credentials: 'same-origin' })
  ).json()) as {
    match: { n: number; precision: number | null };
    category: { n: number; precision: number | null };
    finding_truth: { n: number; precision: number | null };
    min_n_for_ratios: number;
  };
export const putLabel = (item_id: string, label_type: string, value: string) =>
  send('/api/admin/compare/label', { item_id, label_type, value });
export const classifyBot = (login: string, cls: 'ai_reviewer' | 'other_bot', product?: string) =>
  send('/api/admin/compare/bot-class', { login, class: cls, product });

export interface StatsHealth {
  generated_at: string | null;
  computed_in_ms: number | null;
  baseline: { basis: string; tiles: string[] } | null;
  tiles: Record<
    string,
    { state: string; live_n: number; min_sample: number; since: string | null }
  >;
}
export const getStatsHealth = async () =>
  (await (
    await fetch('/api/admin/public-stats/health', { credentials: 'same-origin' })
  ).json()) as StatsHealth;
export const recomputeStats = () => send('/api/admin/public-stats/recompute', {});

export interface LlmStatus {
  config: {
    enabled: boolean;
    chain: string[];
    sampleRate: number;
    dailyBudgetUsd: number;
    monthlyBudgetUsd: number;
  };
  keys: { anthropic: boolean; fireworks: boolean };
  usage: Record<
    'today' | 'month',
    {
      calls: number;
      in_tokens: number;
      out_tokens: number;
      cost_usd: number;
      failures: number;
      fallbacks: number;
    }
  >;
  breakers: Record<string, { fails: number; open: boolean }>;
  prompt_version: string;
  models: string[];
}
export const getLlmStatus = async () =>
  (await (
    await fetch('/api/admin/compare/llm/status', { credentials: 'same-origin' })
  ).json()) as LlmStatus;
export const setLlmConfig = (b: {
  enabled?: boolean;
  chain?: string[];
  sample_rate?: number;
  daily_budget_usd?: number;
  monthly_budget_usd?: number;
}) => send('/api/admin/compare/llm/config', b);
