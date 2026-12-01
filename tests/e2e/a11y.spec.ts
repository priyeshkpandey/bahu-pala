import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';

/** Zero serious/critical axe violations on every public view, in each theme/viewport project. */
async function scan(page: Page, label: string) {
  const res = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  const bad = res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  const summary = bad.map(
    (v) => `${v.id} (${v.impact}): ${v.nodes.length} nodes e.g. ${v.nodes[0]?.html.slice(0, 120)}`,
  );
  expect(bad, `${label}\n${summary.join('\n')}`).toEqual([]);
}

test.describe('accessibility (axe)', () => {
  test('home', async ({ page }) => {
    await page.goto('/');
    await page.waitForTimeout(1500); // stats strip loads after idle
    await scan(page, 'home');
  });
  test('privacy and methodology', async ({ page }) => {
    await page.goto('/privacy');
    await scan(page, 'privacy');
    await page.goto('/methodology');
    await scan(page, 'methodology');
  });
  test('report (all tabs)', async ({ page }) => {
    await page.goto('/');
    await page
      .getByLabel(/public github pull request or repository url/i)
      .fill('https://github.com/honojs/hono/pull/5671');
    await page.getByRole('button', { name: /analyze/i }).click();
    await expect(page.getByRole('img', { name: /risk score/i })).toBeVisible();
    await scan(page, 'report overview');
    await page.getByRole('tab', { name: /findings/i }).click();
    await scan(page, 'report findings');
    await page.getByRole('tab', { name: 'Checklist' }).click();
    await scan(page, 'report checklist');
  });
  test('repo queue', async ({ page }) => {
    await page.goto('/');
    await page
      .getByLabel(/public github pull request or repository url/i)
      .fill('https://github.com/honojs/website');
    await page.getByRole('button', { name: /analyze/i }).click();
    await expect(page.locator('table tbody tr').first()).toBeVisible({ timeout: 60_000 });
    await scan(page, 'repo queue');
  });
});
