/**
 * Publishes the Action to its own public repo (GitHub Marketplace needs `action.yml` at the repo root and no workflow
 * files, so the Action cannot be listed from a subfolder of this repo).
 *
 *   npx tsx scripts/publish-action.ts                 -> build, sync, push (creates the repo on first run)
 *   npx tsx scripts/publish-action.ts --tag v1.0.2    -> also tag v1.0.2 and move the major tag (v1)
 *
 * Uses your local `gh` login; no secrets involved. Run it whenever `src/core`, `src/server/integrations` or `action/` change.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const OWNER = 'priyeshkpandey';
const REPO = 'pr-risk-gate-action';
const SLUG = `${OWNER}/${REPO}`;
const SOURCE = 'https://github.com/priyeshkpandey/bahu-pala';
const SITE = 'https://pr-gate-bahu-pala.com';

const sh = (cmd: string, args: string[], cwd?: string) =>
  execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();

const tagArg = process.argv.includes('--tag')
  ? process.argv[process.argv.indexOf('--tag') + 1]
  : undefined;
if (tagArg && !/^v\d+\.\d+\.\d+$/.test(tagArg)) throw new Error('--tag must look like v1.2.3');

const mit = (year: number) => `MIT License

Copyright (c) ${year} Priyesh Kumar Pandey

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;

function marketplaceReadme(): string {
  let r = readFileSync('action/README.md', 'utf8');
  r = r.replaceAll('priyeshkpandey/bahu-pala/action@v1', `${SLUG}@v1`);
  r = r.replaceAll('(../METHODOLOGY.md)', `(${SOURCE}/blob/main/METHODOLOGY.md)`);
  r = r.replace(
    '`npm run build:action` bundles',
    '`npm run build:action` (in the source repo) bundles',
  );
  return `${r.trimEnd()}

## Source and license

This repository is generated from [bahu-pala](${SOURCE}) by \`scripts/publish-action.ts\`; \`dist/index.js\` is the bundled build of that code. Open issues here or on the source repo. MIT licensed. Web app: ${SITE}
`;
}

function main() {
  console.log('Building the bundle…');
  sh('npm', ['run', 'build:action']);
  const sourceSha = sh('git', ['rev-parse', '--short', 'HEAD']);
  if (sh('git', ['status', '--porcelain', 'action', 'src', 'scripts/build-action.ts']) !== '')
    throw new Error('Commit your changes first so the published bundle matches a source commit.');

  const work = mkdtempSync(join(tmpdir(), 'publish-action-'));
  try {
    let exists = true;
    try {
      sh('gh', ['repo', 'view', SLUG, '--json', 'name']);
    } catch {
      exists = false;
    }
    if (!exists) {
      console.log(`Creating ${SLUG}…`);
      sh('gh', [
        'repo',
        'create',
        SLUG,
        '--public',
        '--description',
        'PR Risk Gate: deterministic, explainable risk report on every pull request. No LLM, no code leaves your runner.',
        '--homepage',
        SITE,
      ]);
    }
    const dir = join(work, REPO);
    sh('gh', ['repo', 'clone', SLUG, dir]);
    mkdirSync(join(dir, 'dist'), { recursive: true });
    copyFileSync('action/action.yml', join(dir, 'action.yml'));
    copyFileSync('action/dist/index.js', join(dir, 'dist/index.js'));
    writeFileSync(join(dir, 'README.md'), marketplaceReadme());
    writeFileSync(join(dir, 'LICENSE'), mit(new Date().getUTCFullYear()));

    sh('git', ['add', '-A'], dir);
    if (sh('git', ['status', '--porcelain'], dir) !== '') {
      sh('git', ['commit', '-m', `Sync from bahu-pala ${sourceSha}`], dir);
      sh('git', ['branch', '-M', 'main'], dir);
      sh('git', ['push', '-u', 'origin', 'main'], dir);
      console.log(`Pushed sync of ${sourceSha}.`);
    } else console.log('Nothing changed; repo already up to date.');

    if (!exists)
      sh('gh', [
        'repo',
        'edit',
        SLUG,
        '--add-topic',
        'github-action,code-review,pull-requests,security,supply-chain,devsecops',
      ]);

    if (tagArg) {
      const major = tagArg.split('.')[0] as string;
      sh('git', ['tag', '-a', tagArg, '-m', `PR Risk Gate Action ${tagArg}`], dir);
      sh('git', ['tag', '-f', '-a', major, '-m', `PR Risk Gate Action ${major}`], dir);
      sh('git', ['push', 'origin', tagArg], dir);
      sh('git', ['push', '-f', 'origin', major], dir);
      console.log(`Tagged ${tagArg} and ${major}.`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
main();
