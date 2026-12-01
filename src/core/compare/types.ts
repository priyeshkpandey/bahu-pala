import type { CheckId, Severity } from '../types.ts';

export type Category =
  | 'tests'
  | 'security_secrets'
  | 'security_other'
  | 'dependencies'
  | 'ci_supply_chain'
  | 'scope_size'
  | 'sensitive_area'
  | 'dangerous_pattern'
  | 'logic_bug'
  | 'error_handling'
  | 'performance'
  | 'concurrency'
  | 'api_design'
  | 'architecture'
  | 'naming_style'
  | 'docs'
  | 'typing'
  | 'other';

export type CommenterClass = 'human' | 'ai_reviewer' | 'other_bot' | 'unknown_bot';
export type ReviewerClass = 'human' | 'ai';
export type Quadrant =
  | 'both'
  | 'ours_only'
  | 'reviewer_only_in_scope'
  | 'reviewer_only_out_scope'
  | 'outdated'
  | 'weak_match';
export type MatchConfidence = 'strong' | 'medium' | 'weak' | 'none';
export type CommentSeverity = 'low' | 'medium' | 'high' | 'critical';

/** Raw GitHub comment shapes (bodies exist only in memory during normalization and are never persisted). */
export interface RawReview {
  id: number;
  userLogin: string;
  userType: string;
  authorAssociation: string;
  state: string;
  body: string;
  commitId?: string;
}
export interface RawInline {
  id: number;
  userLogin: string;
  userType: string;
  authorAssociation: string;
  path: string;
  line: number | null;
  originalLine: number | null;
  position: number | null;
  commitId?: string;
  inReplyToId: number | null;
  htmlUrl: string;
  body: string;
}
export interface RawIssueComment {
  id: number;
  userLogin: string;
  userType: string;
  authorAssociation: string;
  htmlUrl: string;
  body: string;
}
export interface CommentBundle {
  reviews: RawReview[];
  inline: RawInline[];
  issue: RawIssueComment[];
}

export interface BotOverride {
  class: 'ai_reviewer' | 'other_bot' | 'human';
  product?: string;
}

/** A substantive reviewer comment reduced to derived fields only: NO text, NO human login. */
export interface NormalizedComment {
  key: string;
  reviewerClass: ReviewerClass;
  /** AI product name (never set for humans). */
  product?: string;
  authorAssoc: string;
  path?: string;
  line?: number;
  outdated: boolean;
  url: string;
  bodyLen: number;
  bodyHash: string;
  severity: CommentSeverity;
  category: Category;
}

export interface Presence {
  human: boolean;
  ai: boolean;
  aiProducts: string[];
  /** Bot logins not in the registry (bots are not people; shown in admin for classification). */
  unknownBots: string[];
}

export interface OurItem {
  checkId: CheckId;
  severity: Severity;
  file?: string;
  line?: number;
  key: string;
}

export interface ReviewItem {
  report_id: string;
  snapshot_ts: string;
  comment_count: number;
  owner: string;
  repo: string;
  pr_number: number;
  head_sha: string;
  pr_ai_authored: boolean;
  ecosystem: string;
  pr_size_band: string;
  side: 'ours' | 'reviewer';
  reviewer_class: ReviewerClass | 'unknown';
  reviewer_name: string | null;
  author_assoc: string | null;
  reviewer_present: boolean;
  check_id: string | null;
  category: string | null;
  covered: boolean;
  severity: string;
  path: string | null;
  line: number | null;
  outdated: boolean;
  matched: boolean;
  match_confidence: MatchConfidence;
  quadrant: Quadrant | null;
  comment_url: string | null;
  body_len: number | null;
  body_hash: string | null;
  item_id: string;
  engine_version: string;
  compare_version: string;
  method: 'heuristic' | 'llm';
  llm_provider: string | null;
  llm_model: string | null;
  prompt_version: string | null;
  llm_confidence: number | null;
}

export interface ComparisonSummary {
  snapshot_ts: string;
  comment_count: number;
  reviewed_by: { human: boolean; ai: boolean };
  ai_reviewers: string[];
  quadrant_counts: Record<ReviewerClass, Partial<Record<Quadrant, number>>>;
  match_mix: Record<ReviewerClass, { strong: number; medium: number; weak: number }>;
  outdated_count: number;
  unknown_bots: number;
}
