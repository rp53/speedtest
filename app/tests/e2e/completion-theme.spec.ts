/*
 * End-to-end tests for completion, theming, and no-agent operation (Task 19.2).
 *
 * Scoped to its own harness + config (playwright.completion-theme.config.ts) so
 * it does not conflict with Task 19.1's shared harness. Three concerns, each
 * mapped to its acceptance criteria:
 *
 *  1. Completion view — drive a fake engine to a clean completion and assert
 *     it shows a compact "test complete" confirmation (the measured values stay
 *     visible in the live panels, so they are NOT re-rendered here) with the
 *     saved result id and NO letter/word grades (Req 10.5, 10.8).
 *
 *  2. Theming — render the REAL served HTML shell (dist/theme/render.js,
 *     renderHtmlShell) with two different token sets and assert the DOM
 *     reflects the app name, logo, and injected :root color tokens, and that
 *     re-rendering with new env-injected tokens changes the rendered theme with
 *     no rebuild (Req 8.3, 8.4, 8.9).
 *
 *  3. No-agent operation — the whole flow is browser-only (no downloadable
 *     Telemetry_Agent). Assert the completion view surfaces NO agent download
 *     link, and that the body POSTed to /api/results now carries the
 *     browser-captured telemetry (os_info / network_info) plus the user-provided
 *     SSID, which map to the existing ssid/network_info/os_info columns (Req 6.8,
 *     6.2).
 */
import { test, expect, type Page } from '@playwright/test';
import { renderHtmlShell } from '../../dist/theme/render.js';
import type { ThemeTokens } from '../../dist/types.js';

const HARNESS_PATH = '/tests/e2e/harness/completion-harness.html';

// A terminal engine status tick with distinctive, grade-free values. These are
// the values the completion view must surface verbatim (2dp / 1dp for loss).
const FINAL_STATUS = {
  testState: 5, // finished
  dlStatus: 942.37,
  ulStatus: 512.08,
  pingStatus: 7.4,
  jitterStatus: 1.23,
  idleLatency: 6.5,
  loadedLatencyDl: 18.2,
  loadedLatencyUl: 24.8, // loaded avg -> 21.50
  packetLoss: 0.4,
  clientIsp: 'Texas State University',
} as const;

// Tokens that would come from Branding_Configuration / process.env at runtime.
const TXST_TOKENS: ThemeTokens = {
  appName: 'TXST Speedtest Portal',
  logoUrl: 'https://cdn.example.edu/txst-logo.svg',
  colorPrimary: '#501214', // maroon (Req 8.8 default role)
  colorAccent: '#8f7f4f', // gold
  surface950: '#020617',
  surfacePanel: '#0f172a',
  textPrimary: '#e2e8f0',
  textSecondary: '#94a3b8',
};

// A DIFFERENT env-injected theme to prove re-theme without rebuild (Req 8.9).
const REBRAND_TOKENS: ThemeTokens = {
  appName: 'Campus Net Check',
  logoUrl: 'https://cdn.example.edu/other-logo.png',
  colorPrimary: '#0b3d91',
  colorAccent: '#22d3ee',
  surface950: '#000814',
  surfacePanel: '#001d3d',
  textPrimary: '#f1f5f9',
  textSecondary: '#64748b',
};

/**
 * Load the harness, wire an intercept for POST /api/results that captures the
 * submitted body and returns 201 { id }, drive a clean completion, and wait for
 * the completion view to render. Returns the captured request body + the id.
 */
async function runToCompletion(
  page: Page,
  id = 4242,
): Promise<{ submittedBody: any }> {
  let submittedBody: any = null;

  // Intercept the results submission. This stands in for the server/DB: the
  // agent fields (SSID/network/OS) are never part of this browser-only body,
  // so the persisted row's agent fields are null (Req 6.8). We assert on the
  // captured body rather than a live DB.
  await page.route('**/api/results', async (route) => {
    const req = route.request();
    if (req.method() === 'POST') {
      submittedBody = req.postDataJSON();
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ id }),
      });
      return;
    }
    await route.continue();
  });

  await page.addInitScript(() => {
    (window as any).__harnessConfig = { baseUrl: '' };
  });

  await page.goto(HARNESS_PATH);
  await page.waitForFunction(() => (window as any).__harnessReady === true);

  // Emit pre-test Building(code)/Floor/Room, then drive the fake engine to done.
  await page.evaluate((status) => {
    const h = (window as any).__harness;
    h.startPretest({ building: '816', floor: 2, room: '250', ticket: 'INC-1001' });
    h.complete(status);
  }, FINAL_STATUS);

  // Completion view renders on the 201; wait for the compact confirmation.
  await expect(page.getByTestId('completion-confirm')).toBeVisible();

  return { submittedBody };
}

test.describe('Completion view — compact confirmation, no grades (Req 10.5, 10.8)', () => {
  test('shows a compact "test complete" confirmation with the saved result id', async ({
    page,
  }) => {
    const id = 4242;
    await runToCompletion(page, id);

    // The measured values remain visible in the live panels; the completion
    // view only confirms the run + shows the saved result id. It does NOT
    // re-render the six-metric grid (no duplicated metrics).
    await expect(page.getByTestId('completion-confirm')).toBeVisible();
    await expect(page.getByTestId('completion-result-id')).toHaveText(String(id));

    // The removed duplicate grid is gone: no per-metric completion cells.
    await expect(page.getByTestId('completion-metrics')).toHaveCount(0);
    await expect(page.getByTestId('completion-downloadMbps')).toHaveCount(0);
  });

  test('completion region contains NO letter or word grades (Req 10.8)', async ({
    page,
  }) => {
    await runToCompletion(page);

    // The rendered text of the completion region must not contain any
    // application-experience grade tokens. We check both standalone letter
    // grades (A/B/C/D/F, whole-word) and common word grades.
    const regionText =
      (await page.getByTestId('live-completion-slot').innerText()).trim();

    const wordGrades = [
      'excellent',
      'very good',
      'good',
      'fair',
      'poor',
      'bad',
      'great',
      'grade',
      'rating',
      'score',
    ];
    for (const word of wordGrades) {
      expect(
        regionText.toLowerCase(),
        `completion region should not contain word grade "${word}"`,
      ).not.toContain(word);
    }

    // Standalone letter grades as whole words (avoid matching "Mbps", "ms",
    // "Download", etc.). \b boundaries keep this from matching substrings.
    const letterGrade = /\b(?:A|B|C|D|F)\b/;
    expect(
      letterGrade.test(regionText),
      `completion region should not contain a standalone letter grade; got: ${regionText}`,
    ).toBe(false);
  });
});

test.describe('No-agent, browser-only operation (Req 6.8, 6.2)', () => {
  test('flow completes with no downloadable agent; body carries browser telemetry', async ({
    page,
  }) => {
    const id = 987654;
    const { submittedBody } = await runToCompletion(page, id);

    // The flow completed with NO downloadable Telemetry_Agent: the harness runs
    // a browser-only engine. The submitted body now carries browser-captured
    // telemetry mapped to the ssid/network_info/os_info columns (Req 6.2). SSID
    // is user-provided (the harness supplies none, so it is null); os_info is
    // read from the navigator; network_info is present only when the browser
    // exposes navigator.connection (null otherwise).
    expect(submittedBody).toBeTruthy();
    expect(submittedBody).toHaveProperty('ssid');
    expect(submittedBody).toHaveProperty('os_info');
    expect(submittedBody).toHaveProperty('network_info');
    // No SSID was entered in this harness run, so it is null.
    expect(submittedBody.ssid).toBeNull();
    // os_info is captured from the browser navigator (a non-empty string).
    expect(typeof submittedBody.os_info === 'string' && submittedBody.os_info.length > 0).toBe(
      true,
    );
    // Browser measurements are mapped from the engine tick.
    expect(submittedBody.dl_mbps).toBeCloseTo(942.37, 2);
    expect(submittedBody.ul_mbps).toBeCloseTo(512.08, 2);
    // building carries the selected CODE; floor is numeric; room optional.
    expect(submittedBody.building).toBe('816');
    expect(submittedBody.floor).toBe(2);
    expect(submittedBody.room).toBe('250');
    expect(submittedBody.ticket_number).toBe('INC-1001');

    // The completion view surfaces NO downloadable-agent affordance: the link
    // and run command have been removed (telemetry is captured in-browser).
    await expect(page.getByTestId('agent-download-link')).toHaveCount(0);
    await expect(page.getByTestId('agent-run-command')).toHaveCount(0);
  });
});

test.describe('Theming applied from Branding_Configuration (Req 8.3, 8.4, 8.9)', () => {
  test('rendered shell reflects the configured app name, logo, and :root tokens', async ({
    page,
  }) => {
    // Render the REAL served shell with the TXST tokens and load it directly.
    await page.setContent(renderHtmlShell(TXST_TOKENS));

    // App name applied to title + heading (Req 8.3).
    await expect(page).toHaveTitle(TXST_TOKENS.appName);
    await expect(page.locator('.app-title')).toContainText(TXST_TOKENS.appName);
    await expect(page.locator('body')).toHaveAttribute(
      'data-app-name',
      TXST_TOKENS.appName,
    );
    // Logo applied (Req 8.3).
    await expect(page.locator('img.app-logo')).toHaveAttribute(
      'src',
      TXST_TOKENS.logoUrl,
    );

    // Color palette injected as :root CSS custom properties (Req 8.4) and
    // actually consumed by the rendered UI.
    const vars = await readRootThemeVars(page);
    expect(vars['--color-primary']).toBe(TXST_TOKENS.colorPrimary);
    expect(vars['--color-accent']).toBe(TXST_TOKENS.colorAccent);
    expect(vars['--surface-950']).toBe(TXST_TOKENS.surface950);
    expect(vars['--surface-panel']).toBe(TXST_TOKENS.surfacePanel);
    expect(vars['--text-primary']).toBe(TXST_TOKENS.textPrimary);
    expect(vars['--text-secondary']).toBe(TXST_TOKENS.textSecondary);

    // The header actually uses the injected surface/border tokens (not a
    // hardcoded color), so a re-theme takes visible effect.
    const headerBg = await page
      .locator('.app-header')
      .evaluate((n) => getComputedStyle(n).backgroundColor);
    expect(headerBg).toBe(hexToRgb(TXST_TOKENS.surfacePanel));
  });

  test('re-theming via env-injected tokens changes the render with NO rebuild (Req 8.9)', async ({
    page,
  }) => {
    // First render: the default TXST theme.
    await page.setContent(renderHtmlShell(TXST_TOKENS));
    await expect(page).toHaveTitle(TXST_TOKENS.appName);
    const before = await readRootThemeVars(page);
    expect(before['--color-primary']).toBe(TXST_TOKENS.colorPrimary);
    const bodyBgBefore = await page
      .locator('body')
      .evaluate((n) => getComputedStyle(n).backgroundColor);
    expect(bodyBgBefore).toBe(hexToRgb(TXST_TOKENS.surface950));

    // Simulate an operator changing Branding_Configuration env vars and the
    // page being reloaded: the SAME renderer, no rebuild, just different
    // resolved tokens. Load the new shell into the same page.
    await page.setContent(renderHtmlShell(REBRAND_TOKENS));

    await expect(page).toHaveTitle(REBRAND_TOKENS.appName);
    await expect(page.locator('.app-title')).toContainText(REBRAND_TOKENS.appName);
    await expect(page.locator('img.app-logo')).toHaveAttribute(
      'src',
      REBRAND_TOKENS.logoUrl,
    );

    const after = await readRootThemeVars(page);
    expect(after['--color-primary']).toBe(REBRAND_TOKENS.colorPrimary);
    expect(after['--color-accent']).toBe(REBRAND_TOKENS.colorAccent);
    // The theme genuinely changed between reloads.
    expect(after['--color-primary']).not.toBe(before['--color-primary']);

    const bodyBgAfter = await page
      .locator('body')
      .evaluate((n) => getComputedStyle(n).backgroundColor);
    expect(bodyBgAfter).toBe(hexToRgb(REBRAND_TOKENS.surface950));
    expect(bodyBgAfter).not.toBe(bodyBgBefore);
  });
});

// --- helpers ----------------------------------------------------------------

/** Read the injected :root CSS custom properties as a map. */
async function readRootThemeVars(page: Page): Promise<Record<string, string>> {
  return page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    const names = [
      '--color-primary',
      '--color-accent',
      '--surface-950',
      '--surface-panel',
      '--text-primary',
      '--text-secondary',
    ];
    const out: Record<string, string> = {};
    for (const n of names) out[n] = cs.getPropertyValue(n).trim();
    return out;
  });
}

/** Convert a #rrggbb hex to the `rgb(r, g, b)` string getComputedStyle returns. */
function hexToRgb(hex: string): string {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgb(${r}, ${g}, ${b})`;
}
