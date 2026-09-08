import { test, expect, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

/**
 * E2E: pre-test flow + Live_Test_View (Task 19.1).
 *
 * Validates Requirements 1.2, 2.1, 9.1, 9.2, 10.1, 10.2, 10.3, 10.4 against the
 * REAL browser assets (public/app/pre-test.js + public/app/live-view.js) driven
 * by a FAKE, scripted engine so behavior is deterministic and network-free.
 *
 * A full server + real measurement backend + RDS is heavy and non-deterministic
 * for timing assertions, so instead each test:
 *   1. builds the theme shell in-page (mirrors src/theme/render.ts renderHtmlShell:
 *      an `#app` mount + injected `:root` CSS custom-property theme tokens);
 *   2. loads the real browser assets from disk with page.addScriptTag({ path });
 *   3. mounts window.PreTest.mountPreTest / window.LiveView.mount;
 *   4. drives the live view with a stub TxstSpeedtest whose scripted status ticks
 *      arrive at a fixed cadence (<=1s) so the ring/stepper/technical assertions
 *      are stable.
 *
 * No Fastify server, measurement backend, or database is required.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// tests/e2e -> app/public/app
const PUBLIC_APP = path.resolve(__dirname, '../../public/app');
const PRE_TEST_JS = path.join(PUBLIC_APP, 'pre-test.js');
const LIVE_VIEW_JS = path.join(PUBLIC_APP, 'live-view.js');

/**
 * The theme shell served by GET / (src/theme/render.ts renderHtmlShell): the
 * `:root` CSS custom-property tokens the assets read via getComputedStyle, plus
 * the `#app` mount. Uses the default TXST maroon/gold command-center tokens.
 */
const SHELL_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>TXST Speedtest Portal</title>
  <style id="txst-theme-tokens">:root {
    --color-primary: #501214;
    --color-accent: #ffc72c;
    --surface-950: #020617;
    --surface-panel: #0f172a;
    --text-primary: #f1f5f9;
    --text-secondary: #94a3b8;
  }</style>
  <style>
    body { margin: 0; background: var(--surface-950); color: var(--text-primary); }
  </style>
</head>
<body data-app-name="TXST Speedtest Portal">
  <main id="app"></main>
</body>
</html>`;

/** Load the shell + real browser assets into a blank page. */
async function loadHarness(page: Page): Promise<void> {
  await page.setContent(SHELL_HTML, { waitUntil: 'domcontentloaded' });
  await page.addScriptTag({ path: PRE_TEST_JS });
  await page.addScriptTag({ path: LIVE_VIEW_JS });
  await page.waitForFunction(
    () =>
      typeof (window as any).PreTest !== 'undefined' &&
      typeof (window as any).LiveView !== 'undefined',
  );
}

/** Mount the pre-test flow into #app with the given auth config. */
async function mountPreTest(
  page: Page,
  opts: { authMode?: 'optional' | 'required'; authenticated?: boolean } = {},
): Promise<void> {
  const authMode = opts.authMode ?? 'optional';
  const authenticated = opts.authenticated ?? false;
  await page.evaluate(
    ({ authMode, authenticated }) => {
      const mount = document.getElementById('app')!;
      mount.setAttribute('data-auth-mode', authMode);
      mount.setAttribute('data-authenticated', String(authenticated));
      (window as any).PreTest.mountPreTest(mount);
    },
    { authMode, authenticated },
  );
}

test.describe('Pre-test flow', () => {
  test('data-collection notice enumerates categories and gates Start until acknowledged (Req 9.1, 9.2)', async ({
    page,
  }) => {
    await loadHarness(page);
    await mountPreTest(page);

    // Req 9.1: the notice modal is shown on load and enumerates each collected
    // data category (identity, IP, geo, ISP, OS/network).
    const modal = page.getByTestId('notice-modal');
    await expect(modal).toBeVisible();
    const categories = modal.locator('.pretest-notice__item');
    await expect(categories).toHaveCount(5);
    for (const id of ['identity', 'client-ip', 'geo-location', 'isp', 'os-network']) {
      await expect(modal.locator(`[data-category="${id}"]`)).toBeVisible();
    }

    // Req 9.2: while the notice is un-acknowledged, Start is prevented.
    const startBtn = page.getByTestId('start-button');
    await expect(startBtn).toBeDisabled();

    // Acknowledging the notice dismisses it and unblocks Start (optional-mode,
    // no location/ticket entered -> nothing else blocks).
    await page.getByTestId('notice-acknowledge').click();
    await expect(modal).toHaveCount(0);
    await expect(startBtn).toBeEnabled();
  });

  test('Location inputs are present before a test starts (Req 2.1)', async ({
    page,
  }) => {
    await loadHarness(page);
    await mountPreTest(page);

    // Req 2.1: inputs for a Location (building + room) exist in the pre-test
    // form. Ticket number, Wi-Fi network, and Private / LAN IP are no longer
    // surfaced in the UI.
    await expect(page.getByTestId('building-input')).toBeVisible();
    await expect(page.getByTestId('room-input')).toBeVisible();
    await expect(page.getByTestId('ticket-input')).toHaveCount(0);
  });

  test('Start emits pretest:start once the notice is acknowledged', async ({ page }) => {
    await loadHarness(page);
    await mountPreTest(page);

    await page.getByTestId('notice-acknowledge').click();
    await page.getByTestId('building-input').fill('Comal');
    await page.getByTestId('room-input').fill('101');

    const detail = await page.evaluate(() => {
      return new Promise<any>((resolve) => {
        const mount = document.getElementById('app')!;
        mount.addEventListener(
          'pretest:start',
          (e: any) => resolve(e.detail),
          { once: true },
        );
        (document.querySelector('[data-testid="start-button"]') as HTMLButtonElement).click();
      });
    });

    expect(detail).toMatchObject({ building: 'Comal', room: '101' });
  });
});

/**
 * Install a fake TxstSpeedtest on window and mount the live view attached to it.
 * The fake exposes `pushTick(status)`, `finish()`, and `fail()` so the test
 * drives scripted ticks at a controlled cadence. Returns nothing; the live view
 * is mounted into #app.
 */
async function mountLiveViewWithFakeEngine(page: Page): Promise<void> {
  await page.evaluate(() => {
    // Minimal stub matching the TxstSpeedtest surface live-view.js consumes:
    // onupdate(status), onend(aborted), onerror(info), start().
    class FakeTxstSpeedtest {
      onupdate: ((s: any) => void) | null = null;
      onend: ((aborted: boolean) => void) | null = null;
      onerror: ((info: any) => void) | null = null;
      start() {
        /* driven manually via window.__fake.pushTick */
      }
    }
    const engine = new FakeTxstSpeedtest();
    const mount = document.getElementById('app')!;
    mount.innerHTML = '';
    const live = (window as any).LiveView.mount(mount);
    live.attach(engine);
    engine.start();
    (window as any).__fake = {
      engine,
      live,
      pushTick(status: any) {
        if (engine.onupdate) engine.onupdate(status);
      },
      finish() {
        if (engine.onend) engine.onend(false);
      },
    };
  });
}

/** Push a single scripted status tick into the fake engine. */
async function pushTick(page: Page, status: Record<string, unknown>): Promise<void> {
  await page.evaluate((s) => (window as any).__fake.pushTick(s), status);
}

test.describe('Live_Test_View driven by scripted engine ticks', () => {
  test('latency ring updates, stepper highlights the active phase as scripted ticks arrive at <=1s, and technical panel shows the four metrics (Req 1.2, 10.1, 10.2, 10.3, 10.4)', async ({
    page,
  }) => {
    await loadHarness(page);
    await mountLiveViewWithFakeEngine(page);

    const ring = page.getByTestId('latency-ring');
    const ringValue = page.getByTestId('latency-ring-value');
    const stepper = page.getByTestId('phase-stepper');
    const technical = page.getByTestId('technical-panel');

    await expect(ring).toBeVisible();
    await expect(stepper).toBeVisible();
    await expect(technical).toBeVisible();

    // Req 10.3: the technical panel surfaces exactly the four metrics.
    for (const key of [
      'tech-idleLatencyMs',
      'tech-loadedLatencyAvgMs',
      'tech-jitterMs',
      'tech-packetLossPct',
    ]) {
      await expect(technical.locator(`[data-testid="${key}"]`)).toBeVisible();
    }

    // --- Tick 1: idle-baseline phase (testState 3 = ping/jitter). --------------
    await pushTick(page, {
      testState: 3,
      pingStatus: 12.5,
      idleLatency: 12.5,
      jitterStatus: 1.2,
      dlStatus: 0,
      ulStatus: 0,
      packetLoss: 0,
    });

    // Req 10.1: the ring reflects the current latency (12.5 -> "13" rounded 0dp).
    await expect(ringValue).toHaveText('13');
    // Req 10.4: the idle-baseline step is the active phase.
    await expect(page.getByTestId('step-idle-baseline')).toHaveAttribute(
      'data-active',
      'true',
    );
    // Req 10.3: idle latency + jitter are surfaced.
    await expect(technical.locator('[data-testid="tech-idleLatencyMs"]')).toHaveText(
      '12.50',
    );
    await expect(technical.locator('[data-testid="tech-jitterMs"]')).toHaveText('1.20');

    // Cadence marker: record the time between the ticks we drive. The engine
    // emits status at intervals not exceeding 1s (Req 1.2, 10.2); here we drive
    // them ~200ms apart and assert each tick is reflected within that budget.
    const t0 = Date.now();

    // --- Tick 2: download phase (testState 2), higher latency under load. ------
    await page.waitForTimeout(200);
    await pushTick(page, {
      testState: 2,
      pingStatus: 42,
      idleLatency: 12.5,
      jitterStatus: 2.4,
      dlStatus: 187.5,
      dlProgress: 0.5,
      loadedLatencyDl: 40,
      packetLoss: 0.5,
    });

    // Req 10.1: ring updates to the new latency (42 -> "42").
    await expect(ringValue).toHaveText('42');
    // Req 10.4: active phase moved to download; idle-baseline now complete.
    await expect(page.getByTestId('step-download')).toHaveAttribute('data-active', 'true');
    await expect(page.getByTestId('step-idle-baseline')).toHaveAttribute(
      'data-complete',
      'true',
    );
    // Download panel reflects the scripted throughput (2 decimals).
    await expect(page.getByTestId('download-mbps')).toHaveText('187.50');

    // --- Tick 3: upload phase (testState 4). -----------------------------------
    await page.waitForTimeout(200);
    await pushTick(page, {
      testState: 4,
      pingStatus: 55,
      idleLatency: 12.5,
      jitterStatus: 3.1,
      ulStatus: 92.25,
      ulProgress: 0.75,
      loadedLatencyDl: 40,
      loadedLatencyUl: 60,
      packetLoss: 1.0,
    });

    // Req 10.4: active phase moved to upload; download now complete.
    await expect(page.getByTestId('step-upload')).toHaveAttribute('data-active', 'true');
    await expect(page.getByTestId('step-download')).toHaveAttribute('data-complete', 'true');
    await expect(page.getByTestId('upload-mbps')).toHaveText('92.25');

    // Req 10.3: with both load phases present, loaded-latency avg = (40+60)/2 = 50,
    // and packet loss is surfaced at 1 decimal.
    await expect(
      technical.locator('[data-testid="tech-loadedLatencyAvgMs"]'),
    ).toHaveText('50.00');
    await expect(
      technical.locator('[data-testid="tech-packetLossPct"]'),
    ).toHaveText('1.0');

    // Req 1.2 / 10.2: the three scripted ticks we drove were reflected within a
    // <=1s cadence budget each (we spaced them ~200ms apart; total well under
    // the per-tick 1s bound). This asserts the view keeps up with the cadence
    // the engine promises.
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeLessThan(1000);

    // --- Completion. -----------------------------------------------------------
    await page.evaluate(() => (window as any).__fake.finish());
    // Req 10.4: on a clean end every step is complete and completion is active.
    await expect(page.getByTestId('step-completion')).toHaveAttribute(
      'data-active',
      'true',
    );
  });

  test('ring latency value changes across successive ticks, confirming live animation input (Req 10.1)', async ({
    page,
  }) => {
    await loadHarness(page);
    await mountLiveViewWithFakeEngine(page);

    const ringValue = page.getByTestId('latency-ring-value');

    await pushTick(page, { testState: 3, pingStatus: 10, idleLatency: 10 });
    await expect(ringValue).toHaveText('10');

    await pushTick(page, { testState: 2, pingStatus: 80, idleLatency: 10, dlStatus: 100 });
    await expect(ringValue).toHaveText('80');

    await pushTick(page, { testState: 4, pingStatus: 30, idleLatency: 10, ulStatus: 50 });
    await expect(ringValue).toHaveText('30');
  });
});
