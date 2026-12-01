import { defineConfig } from '@playwright/test';

// E2E runs against a built local server (memory storage, real GitHub via .env GITHUB_TOKEN) or E2E_BASE_URL (e.g. prod).
// Uses the installed Google Chrome (no browser download). Synthetic header skips per-client rate limits and marks traffic synthetic.
const base = process.env.E2E_BASE_URL ?? 'http://localhost:8794';
const secret = process.env.E2E_SMOKE_SECRET ?? 'e2e-local-secret';

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 90_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: base,
    channel: 'chrome',
    extraHTTPHeaders: { 'x-smoke-secret': secret },
    trace: 'off',
  },
  projects: [
    {
      name: 'desktop-light',
      use: { viewport: { width: 1280, height: 800 }, colorScheme: 'light' },
    },
    { name: 'desktop-dark', use: { viewport: { width: 1280, height: 800 }, colorScheme: 'dark' } },
    {
      name: 'mobile',
      use: {
        viewport: { width: 390, height: 844 },
        colorScheme: 'light',
        isMobile: true,
        hasTouch: true,
      },
    },
  ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: 'node dist/server/index.js',
        url: 'http://localhost:8794/health',
        reuseExistingServer: true,
        timeout: 30_000,
        env: { PORT: '8794', STORAGE: 'memory', SMOKE_SECRET: secret },
      },
});
