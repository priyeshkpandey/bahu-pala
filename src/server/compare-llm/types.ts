import { z } from 'zod';
import { ALL_CATEGORIES } from '../../core/compare/taxonomy.ts';
import type { Category } from '../../core/compare/types.ts';

/** Input to ONE comparison call (a whole PR). Ids are synthetic (F1.., C1..) and assigned by code, never by the model. */
export interface CompareInput {
  findings: Array<{
    finding_id: string;
    check_id: string;
    title: string;
    path?: string;
    line?: number;
    severity: string;
    evidence: string;
  }>;
  comments: Array<{
    comment_id: string;
    reviewer_class: 'human' | 'ai';
    path?: string;
    line?: number;
    outdated: boolean;
    body: string;
  }>;
}

const CATS = ALL_CATEGORIES as unknown as [Category, ...Category[]];

/** Enum-only output: no free-text field, so comment text can never leak into storage through the model's answer. */
export const OutputSchema = z.strictObject({
  comments: z.array(
    z.strictObject({
      comment_id: z.string().max(12),
      substantive: z.boolean(),
      category: z.enum(CATS),
      severity: z.enum(['low', 'medium', 'high']),
      matches: z.array(
        z.strictObject({
          finding_id: z.string().max(12),
          relation: z.enum(['same_issue', 'related', 'unrelated']),
          confidence: z.enum(['high', 'medium', 'low']),
        }),
      ),
    }),
  ),
});
export type CompareOutput = z.infer<typeof OutputSchema>;

/** Hand-written JSON Schema for provider-side enforcement (kept in sync by a test). */
export const OUTPUT_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['comments'],
  properties: {
    comments: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['comment_id', 'substantive', 'category', 'severity', 'matches'],
        properties: {
          comment_id: { type: 'string' },
          substantive: { type: 'boolean' },
          category: { type: 'string', enum: [...ALL_CATEGORIES] },
          severity: { type: 'string', enum: ['low', 'medium', 'high'] },
          matches: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['finding_id', 'relation', 'confidence'],
              properties: {
                finding_id: { type: 'string' },
                relation: { type: 'string', enum: ['same_issue', 'related', 'unrelated'] },
                confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
              },
            },
          },
        },
      },
    },
  },
} as const;

export type LlmOutcome =
  | 'ok'
  | 'invalid'
  | 'timeout'
  | 'refusal'
  | 'rate_limited'
  | 'truncated'
  | 'http'
  | 'budget'
  | 'breaker'
  | 'disabled';

export class LlmError extends Error {
  constructor(
    readonly kind: Exclude<LlmOutcome, 'ok' | 'budget' | 'breaker' | 'disabled'>,
    message: string,
  ) {
    super(message);
    this.name = 'LlmError';
  }
}

export interface LlmResult {
  output: CompareOutput;
  provider: string;
  model: string;
  inTokens: number;
  outTokens: number;
  latencyMs: number;
}

export interface CompareLLM {
  /** `anthropic:claude-haiku-5-5` | `fireworks:<slug>` */
  readonly name: string;
  classifyAndMatch(input: CompareInput, opts: { timeoutMs: number }): Promise<LlmResult>;
}
