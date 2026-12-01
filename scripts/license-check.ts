// Lists licenses of installed production dependencies and flags anything that is not permissive.  npm run license-check
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const paths = execFileSync('npm', ['ls', '--omit=dev', '--all', '--parseable'], {
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
})
  .split('\n')
  .filter((p) => p.includes('node_modules'));
const OK =
  /^(MIT|ISC|Apache-2\.0|BSD-2-Clause|BSD-3-Clause|0BSD|BlueOak-1\.0\.0|Python-2\.0|CC0-1\.0|Unlicense|CC-BY-4\.0|MIT-0)$/;
const counts = new Map<string, number>();
const flagged: string[] = [];
for (const p of new Set(paths)) {
  try {
    const pkg = JSON.parse(readFileSync(join(p, 'package.json'), 'utf8'));
    const lic: string =
      typeof pkg.license === 'string'
        ? pkg.license
        : (pkg.license?.type ??
          pkg.licenses?.map((l: { type: string }) => l.type).join(' OR ') ??
          'UNKNOWN');
    counts.set(lic, (counts.get(lic) ?? 0) + 1);
    const parts = lic
      .replace(/[()]/g, '')
      .split(/ OR | AND |\//)
      .map((s) => s.trim());
    if (!parts.some((s) => OK.test(s))) flagged.push(`${pkg.name}@${pkg.version}: ${lic}`);
  } catch {
    // not a package directory
  }
}
console.log(
  [...counts]
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n'),
);
if (flagged.length) {
  console.log(`\nREVIEW (${flagged.length}):\n${flagged.join('\n')}`);
  process.exit(1);
}
console.log('\nall production dependencies use permissive licenses');
