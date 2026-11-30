export type ErrorCode =
  | 'INVALID_URL'
  | 'NOT_A_PR'
  | 'NOT_A_REPO'
  | 'NOT_FOUND_OR_PRIVATE'
  | 'REPORT_NOT_FOUND'
  | 'RATE_LIMITED'
  | 'TOO_MANY_SCANS'
  | 'GITHUB_RATE_LIMITED'
  | 'SCAN_BUDGET_LOW'
  | 'UPSTREAM_ERROR'
  | 'INVALID_EVENTS'
  | 'INVALID_CURSOR';

const STATUS: Record<ErrorCode, 400 | 404 | 429 | 502 | 503> = {
  INVALID_URL: 400,
  NOT_A_PR: 400,
  NOT_A_REPO: 400,
  NOT_FOUND_OR_PRIVATE: 404,
  REPORT_NOT_FOUND: 404,
  RATE_LIMITED: 429,
  TOO_MANY_SCANS: 429,
  GITHUB_RATE_LIMITED: 503,
  SCAN_BUDGET_LOW: 503,
  UPSTREAM_ERROR: 502,
  INVALID_EVENTS: 400,
  INVALID_CURSOR: 400,
};

/** Error with a stable public code. The message is safe to show to users; never include secrets. */
export class ApiError extends Error {
  readonly status: 400 | 404 | 429 | 502 | 503;
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly retryAfter?: number,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = STATUS[code];
  }

  toBody() {
    return { error: { code: this.code, message: this.message, retry_after: this.retryAfter } };
  }
}
