import { z } from 'zod';

/**
 * Allowlist of CLIENT-sent events and their prop shapes. Adding a UI control => add its event here
 * (+ a test). Server-only events (api_analyze, analyze_success, analyze_error, rate_limited, llm_call,
 * repo_scan_*, review_compare_computed) are never accepted from the client, so they cannot be spoofed.
 */
const s = (max = 80) => z.string().max(max);
const n = z.number().finite();
const b = z.boolean();

export const CLIENT_EVENTS = {
  page_view: z.object({ view: s(20) }),
  session_start: z.object({}),
  session_end: z.object({ duration_ms: n }),
  page_visible_ms: z.object({ ms: n }),
  url_input_focus: z.object({}),
  example_pr_click: z.object({ index: n }),
  analyze_submit: z.object({ source: s(20) }),
  analyze_result: z.object({
    ok: b,
    ms: n.optional(),
    cached: b.optional(),
    code: s(40).optional(),
  }),
  report_view: z.object({ band: s(20), cached: b }),
  finding_expand: z.object({ check: s(8), severity: s(12) }),
  tab_switch: z.object({ tab: s(20) }),
  copy_markdown: z.object({}),
  export_json: z.object({}),
  copy_link: z.object({}),
  open_on_github: z.object({}),
  copy_checklist: z.object({}),
  checklist_toggle: z.object({ check: s(12) }),
  feedback_useful: z.object({
    report_id: s(40),
    vote: z.enum(['up', 'down']),
    tags: z.array(s(30)).max(5),
  }),
  theme_toggle: z.object({ theme: s(10) }),
  scroll_depth: z.object({ pct: n }),
  time_to_first_interaction: z.object({ ms: n }),
  time_on_report: z.object({ ms: n }),
  web_vitals: z.object({
    lcp: n.optional(),
    cls: n.optional(),
    inp: n.optional(),
    ttfb: n.optional(),
  }),
  client_error: z.object({ hash: s(16), frame: s(160), kind: s(20) }),
  repo_scan_submit: z.object({ source: s(20) }),
  repo_scan_result: z.object({
    ok: b,
    ms: n.optional(),
    code: s(40).optional(),
    truncated: b.optional(),
    cached: b.optional(),
  }),
  queue_filter_change: z.object({ filter: s(30), value: z.union([s(30), b]) }),
  queue_sort: z.object({ key: s(20) }),
  queue_row_expand: z.object({}),
  queue_row_click: z.object({}),
  deep_analyze_click: z.object({ source: z.enum(['auto', 'manual']) }),
  queue_export: z.object({ format: s(10) }),
  scan_share: z.object({}),
  load_more: z.object({ page: n }),
  stats_strip_view: z.object({ states: z.record(z.string().max(4), z.string().max(10)) }),
  stat_tile_view: z.object({ id: s(4), state: s(10) }),
  stat_tile_click: z.object({ id: s(4) }),
  stat_share: z.object({ id: s(4), method: s(10) }),
  methodology_open: z.object({ from: s(20) }),
  ticker_view: z.object({}),
  // Generic funnel hooks: any element with data-cta="id" (install Action, pricing, digest...) and any external link (host only, never a path).
  cta_click: z.object({ id: s(30), view: s(20) }),
  outbound_click: z.object({ host: s(60), view: s(20) }),
  metrics_dropped: z.object({ count: n }),
} as const;

export type ClientEventName = keyof typeof CLIENT_EVENTS;

/** Sampling category per event (flags can set a per-category rate). */
export const CATEGORY: Record<string, string> = {
  scroll_depth: 'engagement',
  time_on_report: 'engagement',
  page_visible_ms: 'engagement',
  finding_expand: 'engagement',
  tab_switch: 'engagement',
  checklist_toggle: 'engagement',
  web_vitals: 'quality',
  client_error: 'quality',
};
export const categoryOf = (name: string) => CATEGORY[name] ?? 'core';

const id = z.string().regex(/^[0-9A-Za-z_-]{10,40}$/);
export const BatchSchema = z.object({
  v: z.literal(1),
  ctx: z.object({
    visitor_id: z.string().regex(/^[0-9A-Za-z_-]{8,64}$/),
    session_id: z.string().regex(/^[0-9A-Za-z_-]{8,64}$/),
    path: s(200).optional(),
    referrer_host: s(100).optional(),
    utm: s(200).optional(),
    tz: s(60).optional(),
    locale: s(20).optional(),
    viewport: s(20).optional(),
    app_version: s(20).optional(),
    gpc: b.optional(),
    exp_stats: z.enum(['on', 'off']).optional(),
  }),
  events: z
    .array(
      z.object({
        id,
        ts_client: n.optional(),
        name: s(40),
        seq: n.optional(),
        path: s(200).optional(),
        workflow_id: s(40).optional(),
        report_id: s(40).optional(),
        props: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .max(50),
});
export type Batch = z.infer<typeof BatchSchema>;
