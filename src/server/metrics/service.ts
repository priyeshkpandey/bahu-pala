import { randomUUID } from 'node:crypto';
import { safeEqual } from '../auth/session.ts';
import type { Store } from '../store/store.ts';
import type { ClientEventName } from './events.ts';
import { BatchSchema, CLIENT_EVENTS, categoryOf } from './events.ts';
import type { EventRow } from './schema.ts';
import type { EventSink } from './sink.ts';
import { parseUa } from './ua.ts';

export interface MetricsOptions {
  enabledDefault: boolean;
  now?: () => number;
  /** Header `x-smoke-secret` equal to this marks traffic synthetic (smoke tests). */
  smokeSecret?: string;
  perVisitorPerHour?: number;
}

/** With GPC/DNT only this minimal, non-engagement set is accepted. */
const ESSENTIAL = new Set([
  'page_view',
  'analyze_submit',
  'analyze_result',
  'report_view',
  'client_error',
  'web_vitals',
]);

/**
 * All metrics logic lives here and is wrapped in try/catch: nothing in this class may throw into a
 * request. Flags are cached for 60 s and refreshed in the background (never awaited on a request path).
 */
export class MetricsService {
  private flags: { enabled: boolean; sampleRates: Record<string, number> };
  private flagsAt = 0;
  private visitors = new Map<string, { n: number; start: number }>();
  private now: () => number;
  droppedByCap = 0;

  constructor(
    readonly sink: EventSink,
    private readonly store: Store,
    private readonly o: MetricsOptions,
  ) {
    this.now = o.now ?? Date.now;
    this.flags = { enabled: o.enabledDefault, sampleRates: {} };
  }

  enabled(): boolean {
    const t = this.now();
    if (t - this.flagsAt > 60_000) {
      this.flagsAt = t;
      void this.store
        .getFlags()
        .then((f) => {
          if (typeof f.METRICS_ENABLED === 'boolean') this.flags.enabled = f.METRICS_ENABLED;
          else this.flags.enabled = this.o.enabledDefault;
          const r = f.SAMPLE_RATES;
          if (r && typeof r === 'object') this.flags.sampleRates = r as Record<string, number>;
        })
        .catch(() => {});
    }
    return this.flags.enabled;
  }

  isSynthetic(headers: { get(name: string): string | null | undefined }): boolean {
    const s = this.o.smokeSecret;
    const given = headers.get('x-smoke-secret');
    return Boolean(s) && typeof given === 'string' && safeEqual(given, s as string);
  }

  /** Daily-scan job traffic (header `x-traffic-source: scan`): real visitors, but excluded from organic dashboards. */
  sourceOf(headers: { get(name: string): string | null | undefined }): 'scan' | undefined {
    return headers.get('x-traffic-source')?.trim().toLowerCase() === 'scan' ? 'scan' : undefined;
  }

  /** Validates and enriches a client batch. Returns 400 only for malformed envelopes. */
  ingest(body: unknown, req: { ua?: string; synthetic: boolean; source?: 'scan' }): 204 | 400 {
    try {
      const parsed = BatchSchema.safeParse(body);
      if (!parsed.success) return 400;
      if (!this.enabled()) return 204;
      const { ctx, events } = parsed.data;
      const t = this.now();
      const ua = parseUa(req.ua);
      const rows: EventRow[] = [];
      for (const e of events) {
        const shape = CLIENT_EVENTS[e.name as ClientEventName];
        if (!shape) continue; // unknown or server-only event name: dropped silently
        if (ctx.gpc && !ESSENTIAL.has(e.name)) continue;
        const props = shape.safeParse(e.props ?? {});
        if (!props.success) continue;
        if (!this.allow(ctx.visitor_id, e.name, t)) continue;
        const tsClient =
          e.ts_client !== undefined && Math.abs(e.ts_client - t) < 86_400_000
            ? new Date(e.ts_client).toISOString()
            : null;
        rows.push({
          id: e.id,
          ts: new Date(t).toISOString(),
          ts_client: tsClient,
          name: e.name,
          visitor_id: ctx.visitor_id,
          session_id: ctx.session_id,
          workflow_id: e.workflow_id ?? null,
          seq: e.seq ?? null,
          path: e.path ?? ctx.path ?? null,
          referrer_host: ctx.referrer_host ?? null,
          utm: ctx.utm ?? null,
          tz: ctx.tz ?? null,
          locale: ctx.locale ?? null,
          device_class: ua.device_class,
          browser: ua.browser,
          os: ua.os,
          viewport: ctx.viewport ?? null,
          app_version: ctx.app_version ?? null,
          report_id: e.report_id ?? null,
          gpc: ctx.gpc ?? false,
          exp_stats: ctx.exp_stats ?? null,
          synthetic: req.synthetic,
          props: JSON.stringify(req.source ? { ...props.data, _src: req.source } : props.data),
        });
      }
      if (rows.length > 0) this.sink.write(rows);
      return 204;
    } catch {
      return 204; // never an error to the client
    }
  }

  /** Server-side event (never client-trusted). Safe to call from any handler. */
  emit(
    name: string,
    props: Record<string, unknown>,
    extra: { report_id?: string; synthetic?: boolean; source?: 'scan' } = {},
  ): void {
    try {
      if (!this.enabled()) return;
      if (!this.sampled(name)) return;
      this.sink.write([
        {
          id: randomUUID().replaceAll('-', ''),
          ts: new Date(this.now()).toISOString(),
          name,
          report_id: extra.report_id ?? null,
          synthetic: extra.synthetic ?? false,
          props: JSON.stringify(extra.source ? { ...props, _src: extra.source } : props),
        },
      ]);
    } catch {
      // swallow: metrics must never break a request
    }
  }

  private sampled(name: string): boolean {
    const rate = this.flags.sampleRates[categoryOf(name)] ?? 1;
    return rate >= 1 || Math.random() < rate;
  }

  private allow(visitor: string, name: string, t: number): boolean {
    if (!this.sampled(name)) return false;
    const cap = this.o.perVisitorPerHour ?? 300;
    const v = this.visitors.get(visitor);
    if (!v || t - v.start > 3_600_000) {
      if (this.visitors.size > 50_000) this.visitors.clear();
      this.visitors.set(visitor, { n: 1, start: t });
      return true;
    }
    if (v.n >= cap) {
      this.droppedByCap++;
      return false;
    }
    v.n++;
    return true;
  }
}
