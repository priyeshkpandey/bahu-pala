/**
 * Daily scan, step 2/3: submit the repo URL through the app's real UI (home page input + Analyze button) in headless
 * Chrome, wait for the triage queue and for the automatic deep analyses of the top PRs to settle, and save a screenshot.
 *   REPO=owner/name APP_URL=https://... tsx scripts/daily-scan/submit-ui.ts
 * Exits non-zero if the queue does not render. Traffic is ordinary visitor traffic (no smoke secret, by owner decision).
 */

import { mkdirSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { parseRepo } from './lib.ts';

const repo = parseRepo(process.env.REPO ?? '');
const app = (process.env.APP_URL ?? 'https://bahu-pala-32odgqwzbq-uc.a.run.app').replace(/\/$/, '');
if (!repo) {
  console.error('REPO must be owner/name');
  process.exit(1);
}

async function main() {
  mkdirSync('daily-scan-out', { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  let analyses = 0;
  let lastAnalysisAt = Date.now();
  page.on('response', (r) => {
    if (r.url().endsWith('/api/analyze') && r.request().method() === 'POST') {
      analyses++;
      lastAnalysisAt = Date.now();
    }
  });
  try {
    await page.goto(app, { waitUntil: 'domcontentloaded' });
    await page
      .getByLabel(/public github pull request or repository url/i)
      .fill(`https://github.com/${repo}`);
    await page.getByRole('button', { name: /analyze/i }).click();
    await page
      .getByRole('note')
      .filter({ hasText: /triage score \(metadata only\)/i })
      .waitFor({ timeout: 90_000 });
    await page.locator('table tbody tr').first().waitFor({ timeout: 90_000 });
    const rows = await page.locator('table tbody tr').count();
    // Let the client's automatic deep analyses (top 10) run. The quiet timer starts NOW (not at script start, which a slow
    // scan can outlast), we give the first analysis up to 30 s to begin, then stop after 15 s without a new one or at 120 s.
    lastAnalysisAt = Date.now();
    const start = Date.now();
    while (Date.now() - start < 120_000) {
      const quietFor = Date.now() - lastAnalysisAt;
      if (analyses === 0 ? Date.now() - start > 30_000 : quietFor > 15_000) break;
      await page.waitForTimeout(1000);
    }
    const snapshot = new URL(page.url()).pathname;
    console.log(
      JSON.stringify({ repo, rows, deep_analyses: analyses, snapshot: `${app}${snapshot}` }),
    );
    await page.screenshot({ path: 'daily-scan-out/result.png', fullPage: false });
  } catch (e) {
    await page.screenshot({ path: 'daily-scan-out/failure.png' }).catch(() => {});
    console.error(`UI submission failed for ${repo}: ${(e as Error).message.split('\n')[0]}`);
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}
void main();
