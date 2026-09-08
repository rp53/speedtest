/*
 * Playwright config SCOPED to Task 19.3 (mobile-viewport Live_Test_View).
 *
 * Follows the same convention Tasks 19.1 / 19.2 established: a per-spec config
 * with its own `testMatch` and its own harness static-server port, so the
 * concurrent e2e tasks never edit the same file or collide on a port. This one
 * pins the project to a phone-class Mobile_Viewport (~480px) and only runs the
 * mobile-live spec (Req 10.9-10.13). Run it with:
 *
 *   npx playwright test -c tests/e2e/playwright.mobile-live.config.ts
 *
 * It reuses the shared harness static server (harness/static-server.mjs) on a
 * dedicated port; nothing here conflicts with 19.1's shared config or 19.2's
 * completion-theme config. If Task 19.1 later lands a shared config, this spec
 * folds in by pointing that config's testDir at tests/e2e — the spec runs the
 * same under a mobile project.
 */
import { defineConfig, devices } from '@playwright/test';

const HARNESS_PORT = 18196;
const BASE_URL = `http://127.0.0.1:${HARNESS_PORT}`;

export default defineConfig({
  // Relative to this config file (ESM package: __dirname unavailable).
  testDir: '.',
  testMatch: /mobile-live\.spec\.ts$/,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 30_000,
  expect: { timeout: 7_500 },
  reporter: [['list']],
  use: {
    baseURL: BASE_URL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: `node harness/static-server.mjs`,
    cwd: '.',
    env: { HARNESS_PORT: String(HARNESS_PORT) },
    url: `${BASE_URL}/tests/e2e/harness/mobile-live.html`,
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
  projects: [
    {
      // Phone-class Mobile_Viewport (Req 10.9). Pinned to 480px — the
      // Mobile_Viewport upper bound — so the 480px breakpoint media queries in
      // responsive.css are exercised at their boundary; touch + isMobile on.
      name: 'mobile-chromium',
      use: {
        ...devices['Pixel 5'],
        viewport: { width: 480, height: 900 },
        isMobile: true,
        hasTouch: true,
      },
    },
  ],
});
