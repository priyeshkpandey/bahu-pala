// LOCAL ONLY: runs the app with an in-memory store, REAL BigQuery analytics, and prints a signed admin session
// cookie so the admin dashboard can be inspected without GitHub OAuth. Nothing is written to Firestore.
//   npx tsx scripts/dev-admin.ts   (needs gcloud ADC). Then in the browser console on localhost:8792:
//   document.cookie = '<printed cookie>; path=/'
import { serve } from '@hono/node-server';
import { BigQueryAnalytics } from '../src/server/analytics/bigquery.ts';
import { createApp } from '../src/server/app.ts';
import { signSession } from '../src/server/auth/session.ts';
import { env } from '../src/server/config.ts';
import { createDeps } from '../src/server/deps.ts';

const deps = createDeps();
deps.analytics = new BigQueryAnalytics({ project: env.gcpProject, dataset: env.bqDataset });
await deps.store.putAdmin(1, { login: 'dev-admin', firstLoginAt: new Date().toISOString() });
const app = createApp(deps);
const { cookie } = signSession(env.sessionSecret, { id: 1, login: 'dev-admin' }, Date.now());
const port = Number(process.env.PORT ?? 8792);
serve({ fetch: app.fetch, port }, () => {
  console.log(`dev admin on http://localhost:${port}/admin`);
  console.log(`cookie: bp_session=${cookie}`);
});
