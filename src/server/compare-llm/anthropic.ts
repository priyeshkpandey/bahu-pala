import Anthropic from '@anthropic-ai/sdk';
import { LLM } from '../config.ts';
import { renderUser, SYSTEM_PROMPT } from './prompt.ts';
import {
  type CompareInput,
  type CompareLLM,
  LlmError,
  type LlmResult,
  OUTPUT_JSON_SCHEMA,
  OutputSchema,
} from './types.ts';

export const ANTHROPIC_MODEL = 'claude-haiku-5-5';

/** Minimal shape of the SDK client we use (lets tests inject a fake transport). */
export interface AnthropicLike {
  messages: { create(params: any, options?: any): Promise<any> };
}

/**
 * Claude Haiku 5.5 via the official SDK. Rules from Anthropic's docs for this model: structured output through
 * `output_config.format` (JSON schema), `effort: 'low'`, NO temperature/top_p/top_k (non-default values 400), NO assistant
 * prefill, check `stop_reason` (refusal has no server-side fallback: our router falls through instead). Thinking is turned
 * off (accepted at effort <= high): this is a constrained extraction job and thinking tokens would only add cost.
 */
export function createAnthropicLlm(
  opts: { apiKey?: string; client?: AnthropicLike; model?: string } = {},
): CompareLLM {
  const model = opts.model ?? ANTHROPIC_MODEL;
  const client: AnthropicLike =
    opts.client ??
    (new Anthropic({ apiKey: opts.apiKey, maxRetries: 0 }) as unknown as AnthropicLike);
  return {
    name: `anthropic:${model}`,
    async classifyAndMatch(input: CompareInput, { timeoutMs }): Promise<LlmResult> {
      const t0 = performance.now();
      let res: any;
      try {
        res = await client.messages.create(
          {
            model,
            max_tokens: LLM.maxOutputTokens,
            system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
            messages: [{ role: 'user', content: renderUser(input) }],
            thinking: { type: 'disabled' },
            output_config: {
              effort: 'low',
              format: { type: 'json_schema', schema: OUTPUT_JSON_SCHEMA },
            },
          },
          { timeout: timeoutMs, maxRetries: 0 },
        );
      } catch (e) {
        throw classify(e);
      }
      if (res.stop_reason === 'refusal') throw new LlmError('refusal', 'model refused');
      if (res.stop_reason === 'max_tokens') throw new LlmError('truncated', 'output truncated');
      const text = (res.content ?? [])
        .filter((b: any) => b.type === 'text')
        .map((b: any) => b.text)
        .join('');
      const parsed = OutputSchema.safeParse(safeJson(text));
      if (!parsed.success) throw new LlmError('invalid', 'output failed schema validation');
      const u = res.usage ?? {};
      return {
        output: parsed.data,
        provider: 'anthropic',
        model,
        inTokens:
          (u.input_tokens ?? 0) +
          (u.cache_creation_input_tokens ?? 0) +
          (u.cache_read_input_tokens ?? 0),
        outTokens: u.output_tokens ?? 0,
        latencyMs: Math.round(performance.now() - t0),
      };
    },
  };
}

function classify(e: unknown): LlmError {
  const err = e as { status?: number; name?: string; message?: string };
  if (
    err?.name === 'APIConnectionTimeoutError' ||
    /timed? ?out|aborted/i.test(String(err?.message))
  )
    return new LlmError('timeout', 'request timed out');
  if (err?.status === 429) return new LlmError('rate_limited', 'rate limited');
  return new LlmError('http', `http ${err?.status ?? 'error'}`); // never forward provider messages (could echo input)
}

export const safeJson = (s: string): unknown => {
  try {
    return JSON.parse(s.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, ''));
  } catch {
    return undefined;
  }
};
