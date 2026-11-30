// Single home for weights, thresholds, flags. Core imports these as data (Phase 1).
export const ENGINE_VERSION = '0.0.0';

export const env = {
  port: Number(process.env.PORT ?? 8787),
  storage: (process.env.STORAGE ?? 'memory') as 'memory' | 'gcp',
  metricsEnabled: (process.env.METRICS_ENABLED ?? 'true') !== 'false',
};
