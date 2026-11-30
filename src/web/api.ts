import type { Report, TriageRow } from '../core/types.ts';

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

async function call<T>(path: string, init?: RequestInit): Promise<T> {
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
  return body as unknown as T;
}

export const analyze = (url: string) =>
  call<AnalyzeResult>('/api/analyze', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url }),
  });
export const getReport = (id: string) =>
  call<AnalyzeResult>(`/api/report/${encodeURIComponent(id)}`);

export interface ScanResult {
  id: string;
  owner: string;
  repo: string;
  open_total: number;
  scanned: number;
  truncated: boolean;
  complete: boolean;
  cache_hit: boolean;
  next_cursor: string | null;
  rows: TriageRow[];
  budget: { graphql_remaining: number | null; rest_remaining: number | null };
}

export const startScan = (url: string) =>
  call<ScanResult>('/api/repo/scan', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url }),
  });
export const nextScanPage = (id: string, cursor: string) =>
  call<ScanResult>(`/api/repo/scan/${encodeURIComponent(id)}?cursor=${encodeURIComponent(cursor)}`);
export const getSnapshot = (id: string) =>
  call<ScanResult>(`/api/repo/snapshot/${encodeURIComponent(id)}`);
