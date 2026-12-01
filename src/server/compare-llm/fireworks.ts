import { LLM } from '../config.ts';
import { safeJson } from './anthropic.ts';
import { renderUser, SYSTEM_PROMPT } from './prompt.ts';
import {
  type CompareInput,
  type CompareLLM,
  LlmError,
  type LlmResult,
  OUTPUT_JSON_SCHEMA,
  OutputSchema,
} from './types.ts';

const URL = 'https://api.fireworks.ai/inference/v1/chat/completions';

/**
 * Fireworks AI (OpenAI-compatible). Per Fireworks' docs: `response_format: {type:'json_schema', json_schema:{name, schema}}`
 * enforces the schema during generation (and disables reasoning output on reasoning models); the schema is ALSO pasted into
 * the prompt; `finish_reason: 'length'` means truncation (failure); `pattern` is best-effort and external `$ref`s are
 * unsupported (our schema uses neither). Output is fence-stripped and zod-validated.
 */
export function createFireworksLlm(opts: {
  apiKey?: string;
  slug: string;
  fetchImpl?: typeof fetch;
}): CompareLLM {
  const doFetch = opts.fetchImpl ?? fetch;
  return {
    name: `fireworks:${opts.slug}`,
    async classifyAndMatch(input: CompareInput, { timeoutMs }): Promise<LlmResult> {
      if (!opts.apiKey) throw new LlmError('http', 'missing key');
      const t0 = performance.now();
      let res: Response;
      try {
        res = await doFetch(URL, {
          method: 'POST',
          headers: { Authorization: `Bearer ${opts.apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: `accounts/fireworks/models/${opts.slug}`,
            temperature: 0,
            max_tokens: LLM.maxOutputTokens,
            messages: [
              {
                role: 'system',
                content: `${SYSTEM_PROMPT}\n\nJSON schema of the object you must return:\n${JSON.stringify(OUTPUT_JSON_SCHEMA)}`,
              },
              { role: 'user', content: renderUser(input) },
            ],
            response_format: {
              type: 'json_schema',
              json_schema: { name: 'CompareOutput', schema: OUTPUT_JSON_SCHEMA },
            },
            context_length_exceeded_behavior: 'error',
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        throw new LlmError('timeout', 'request failed or timed out');
      }
      if (res.status === 429) throw new LlmError('rate_limited', 'rate limited');
      if (!res.ok) throw new LlmError('http', `http ${res.status}`);
      const body = (await res.json().catch(() => ({}))) as any;
      const choice = body?.choices?.[0];
      if (choice?.finish_reason === 'length') throw new LlmError('truncated', 'output truncated');
      const parsed = OutputSchema.safeParse(safeJson(String(choice?.message?.content ?? '')));
      if (!parsed.success) throw new LlmError('invalid', 'output failed schema validation');
      return {
        output: parsed.data,
        provider: 'fireworks',
        model: opts.slug,
        inTokens: body?.usage?.prompt_tokens ?? 0,
        outTokens: body?.usage?.completion_tokens ?? 0,
        latencyMs: Math.round(performance.now() - t0),
      };
    },
  };
}
