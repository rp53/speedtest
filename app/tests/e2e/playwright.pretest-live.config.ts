/*
 * Playwright config SCOPED to Task 19.1 (pre-test flow + Live_Test_View).
 *
 * Matches the per-spec convention Tasks 19.2 / 19.3 established: a config
 * pinned via `testMatch` to a single spec. This spec is self-contained — it
 * builds the theme shell in-page and loads the real browser assets from disk
 * with `page.addScriptTag`, so it needs NO webServer. Run it with:
 *
 *   npx playwright test -c tests/e2e/playwright.pretest-live.config.ts
 */
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: /pretest-live\.spec\.ts$/,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 30_000,
  expect: { timeout: 7_500 },
  reporter: [['list']],
  use: { trace: 'on-first-retry', screenshot: 'only-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
