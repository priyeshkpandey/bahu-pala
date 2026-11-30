import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { env } from './config.ts';
import { createDeps } from './deps.ts';

const deps = createDeps();
const app = createApp(deps);
const server = serve({ fetch: app.fetch, port: env.port }, (info) => {
  console.log(`bahu-pala listening on :${info.port} (storage=${env.storage})`);
});

// Cloud Run sends SIGTERM before stopping: flush buffered metrics (<= 8 s), then exit.
process.on('SIGTERM', () => {
  server.close();
  void (deps.sink.shutdown?.(8000) ?? Promise.resolve()).finally(() => process.exit(0));
});
