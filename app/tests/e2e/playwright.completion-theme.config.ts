/*
 * Playwright config SCOPED to Task 19.2 (completion, theming, no-agent).
 *
 * Deliberately separate from Task 19.1's shared playwright.config.ts so the two
 * concurrent e2e tasks never edit the same file. `testMatch` pins this project
 * to only the completion-theme spec, and it boots its own harness static server
 * on a dedicated port. Run it with:
 *
 *   npx playwright test -c tests/e2e/playwright.completion-theme.config.ts
 *
 * If Task 19.1 later lands a shared config, this spec can be folded in by
 * pointing that config's testDir at tests/e2e; nothing here conflicts.
 */
import { defineConfig, devices } from '@playwright/test';

const HARNESS_PORT = 18195;

export default defineConfig({
  // Relative to this config file (the package is an ES module, so __dirname is
  // unavailable). Playwright resolves testDir against the config location.
  testDir: '.',
  testMatch: /completion-theme\.spec\.ts$/,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 30_000,
  expect: { timeout: 7_500 },
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${HARNESS_PORT}`,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: `node harness/static-server.mjs`,
    cwd: '.',
    env: { HARNESS_PORT: String(HARNESS_PORT) },
    url: `http://127.0.0.1:${HARNESS_PORT}/tests/e2e/harness/completion-harness.html`,
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
