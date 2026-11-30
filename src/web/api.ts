import type { Report } from '../core/types.ts';

export interface PrSummary {
  owner: string;
  repo: string;
  number: number;
  title: string;
  head_sha: string;
  url: string;
}
export interface AnalyzeResult {
  id: string;
  cached: boolean;
  stale?: boolean;
  pr: PrSummary;
  report: Report;
}

export class ApiFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly retryAfter?: number,
  ) {
    super(message);
  }
}

async function call(path: string, init?: RequestInit): Promise<AnalyzeResult> {
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch {
    throw new ApiFailure('NETWORK', 'Network error');
  }
  const body = (await res.json().catch(() => ({}))) as {
    error?: { code?: string; message?: string; retry_after?: number };
  };
  if (!res.ok)
    throw new ApiFailure(
      body.error?.code ?? 'UPSTREAM_ERROR',
      body.error?.message ?? 'Request failed',
      body.error?.retry_after,
    );
  return body as unknown as AnalyzeResult;
}

export const analyze = (url: string) =>
  call('/api/analyze', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url }),
  });
export const getReport = (id: string) => call(`/api/report/${encodeURIComponent(id)}`);
