import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
    // Playwright e2e specs (tests/e2e/*.spec.ts) are driven by Playwright, not
    // vitest. Exclude them so `npm test` never tries to run them.
    exclude: ['**/node_modules/**', '**/dist/**', 'tests/e2e/**'],
    // Testcontainers-backed persistence tests can take a while to spin up.
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
