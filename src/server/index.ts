import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { env } from './config.ts';
import { createDeps } from './deps.ts';

const app = createApp(createDeps());
const server = serve({ fetch: app.fetch, port: env.port }, (info) => {
  console.log(`bahu-pala listening on :${info.port} (storage=${env.storage})`);
});

// Phase 4 adds the metrics buffer flush here (<= 8 s) before exit.
process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
});
