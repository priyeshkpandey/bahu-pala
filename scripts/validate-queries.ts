// Dry-runs every admin query against BigQuery (syntax + schema check, reports bytes). Needs ADC. Run: npm run validate-queries
import { BigQueryAnalytics } from '../src/server/analytics/bigquery.ts';
import { QUERIES } from '../src/server/analytics/queries.ts';

const bq = new BigQueryAnalytics({
  project: process.env.GOOGLE_CLOUD_PROJECT ?? 'bahu-pala',
  dataset: process.env.BQ_DATASET ?? 'bahu_pala',
});
const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
const from = new Date(Date.now() - 14 * 86_400_000).toISOString().slice(0, 10);
const to = new Date().toISOString().slice(0, 10);
const sample = {
  from,
  to,
  synth: true,
  device: '',
  name: '',
  day,
  cls: '',
  quadrant: '',
  method: 'heuristic',
};
let failed = 0;
for (const name of Object.keys(QUERIES)) {
  try {
    const bytes = await bq.dryRun(name, sample);
    console.log(`ok    ${name.padEnd(22)} ${bytes} bytes`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name.padEnd(22)} ${String((e as Error).message).split('\n')[0]}`);
  }
}
process.exit(failed ? 1 : 0);
