import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';

const REFERENCE_PRS = [
  'https://github.com/honojs/hono/pull/5680',
  'https://github.com/honojs/hono/pull/5671',
  'https://github.com/facebook/react/pull/31000',
  'https://github.com/vitejs/vite/pull/24210',
  'https://github.com/flutter/flutter/pull/196758',
];
const REPOS = [
  'https://github.com/honojs/website',
  'https://github.com/octocat/linguist',
  'https://github.com/honojs/hono',
];

async function submit(page: Page, url: string) {
  await page.goto('/');
  await page.getByLabel(/public github pull request or repository url/i).fill(url);
  await page.getByRole('button', { name: /analyze/i }).click();
}

const noHorizontalScroll = async (page: Page) =>
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);

test.describe('public site', () => {
  test('home renders, shows the detection hint, and the theme choice persists', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Know where to look first');
    await page
      .getByLabel(/public github pull request or repository url/i)
      .fill('https://github.com/honojs/hono');
    await expect(page.getByText('Repository detected')).toBeVisible();
    await page
      .getByLabel(/public github pull request or repository url/i)
      .fill('https://github.com/honojs/hono/pull/1');
    await expect(page.getByText('Pull request detected')).toBeVisible();
    await noHorizontalScroll(page);
    const before = await page.locator('html').getAttribute('data-bs-theme');
    await page.getByRole('button', { name: /switch to (light|dark) theme/i }).click();
    const after = await page.locator('html').getAttribute('data-bs-theme');
    expect(after).not.toBe(before);
    await page.reload();
    expect(await page.locator('html').getAttribute('data-bs-theme')).toBe(after);
  });

  test('privacy and methodology pages render without a full reload', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('link', { name: 'Privacy' }).click();
    await expect(page.getByRole('heading', { name: 'Privacy', level: 1 })).toBeVisible();
    await page.goto('/methodology');
    await expect(
      page.getByRole('heading', { name: /how the statistics are calculated/i }),
    ).toBeVisible();
    await noHorizontalScroll(page);
  });

  test('invalid and non-PR URLs show actionable errors (no server round trip needed)', async ({
    page,
  }) => {
    await submit(page, 'https://evil.example.com/a/b/pull/1');
    await expect(page.getByRole('alert')).toContainText(/does not look like a pull request/i);
    await submit(page, 'https://github.com/honojs');
    await expect(page.getByRole('alert')).toContainText(/not a repository url/i);
  });

  for (const url of REFERENCE_PRS) {
    test(`analyzes ${url.replace('https://github.com/', '')}`, async ({ page }) => {
      await submit(page, url);
      await expect(page.getByRole('img', { name: /risk score \d+ out of 100/i })).toBeVisible();
      await expect(page.getByRole('tab', { name: 'Overview' })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Review first' })).toBeVisible();
      await page.getByRole('tab', { name: /findings/i }).click();
      await page.getByRole('tab', { name: 'Checklist' }).click();
      await expect(page.getByText('Reviewer checklist')).toBeVisible();
      await noHorizontalScroll(page);
      // shared link reloads the stored report
      const path = new URL(page.url()).pathname;
      expect(path).toMatch(/^\/r\//);
      await page.reload();
      await expect(page.getByRole('img', { name: /risk score/i })).toBeVisible();
    });
  }

  for (const url of REPOS) {
    test(`scans ${url.replace('https://github.com/', '')}`, async ({ page }) => {
      await submit(page, url);
      await expect(page.getByRole('note')).toContainText(/triage score \(metadata only\)/i);
      await expect(page.locator('table tbody tr').first()).toBeVisible({ timeout: 60_000 });
      await expect(page.getByText(/open prs/i).first()).toBeVisible();
      const rows = await page.locator('table tbody tr').count();
      expect(rows).toBeGreaterThan(0);
      await page.getByLabel('Sort order').selectOption('age');
      await page.getByText('Why?').first().click();
      await expect(page.getByText(/top triage reasons/i).first()).toBeVisible();
      await noHorizontalScroll(page);
      expect(new URL(page.url()).pathname).toMatch(/^\/s\//); // snapshot link
      await page.reload();
      await expect(page.getByText(/shared snapshot/i)).toBeVisible();
    });
  }

  test('the admin surface is invisible (404) to anonymous visitors', async ({ request }) => {
    for (const p of ['/admin', '/api/admin/me', '/api/admin/view/overview', '/internal/rollup']) {
      expect((await request.get(p)).status(), p).toBe(404);
    }
  });
});
