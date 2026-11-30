// Fails when public bundles exceed budgets. Run after `vite build`. Admin bundle is separate (later phase).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const BUDGET = { jsGzKb: 60, cssGzKb: 60, cssTargetGzKb: 40 };
const dir = 'dist/web/assets';
let jsGz = 0;
let cssGz = 0;
for (const f of readdirSync(dir)) {
  const gz = gzipSync(readFileSync(join(dir, f))).length;
  if (f.endsWith('.js')) jsGz += gz;
  if (f.endsWith('.css')) cssGz += gz;
}
const kb = (n: number) => Math.round((n / 1024) * 10) / 10;
console.log(
  `public JS ${kb(jsGz)} KB gz (budget ${BUDGET.jsGzKb}) · public CSS ${kb(cssGz)} KB gz (target ${BUDGET.cssTargetGzKb}, hard ${BUDGET.cssGzKb})`,
);
let failed = false;
if (kb(jsGz) > BUDGET.jsGzKb) console.error('FAIL: JS over budget'), (failed = true);
if (kb(cssGz) > BUDGET.cssGzKb)
  console.error('FAIL: CSS over hard ceiling (DECIDE-8)'), (failed = true);
else if (kb(cssGz) > BUDGET.cssTargetGzKb) console.warn('WARN: CSS above the 40 KB target');
process.exit(failed ? 1 : 0);
