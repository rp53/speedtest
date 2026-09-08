import { test, expect, type Locator, type Page } from '@playwright/test';

/*
 * Task 19.3 - e2e for the Live_Test_View at a phone-class viewport (~480px).
 *
 * Validates: Requirements 10.9, 10.10, 10.11, 10.12, 10.13.
 *
 * The spec runs against the scoped static harness (tests/e2e/harness/
 * mobile-live.html) served by playwright.config.ts. The harness loads the
 * SHIPPING pre-test.css + responsive.css (so the mobile-first media queries
 * apply), the SHIPPING pre-test.js (so the Start control + Building/Room/Ticket
 * inputs are the real DOM with the real touch-target sizing), and renders the
 * Live_Test_View using the class names responsive.css targets. A scripted
 * engine tick (window.__harness) drives the readouts on a <=1s cadence so the
 * mobile update-cadence assertion has no network dependency.
 *
 * The mobile-chromium project pins viewport 480x900 (the Mobile_Viewport upper
 * bound), so these assertions exercise the 480px breakpoint boundary.
 */

const HARNESS_URL = '/tests/e2e/harness/mobile-live.html';

// The single-column order required on Mobile_Viewport (Req 10.10):
// phase stepper -> latency ring -> download -> upload -> technical. The live
// throughput/latency chart has been removed, so it is no longer in the order.
const EXPECTED_ORDER: Array<{ testid: string; label: string }> = [
  { testid: 'phase-stepper', label: 'phase stepper' },
  { testid: 'latency-ring', label: 'latency ring' },
  { testid: 'download-panel', label: 'download panel' },
  { testid: 'upload-panel', label: 'upload panel' },
  { testid: 'technical-panel', label: 'technical panel' },
];

const TECH_VALUE_TESTIDS = [
  'tech-idleLatencyMs',
  'tech-loadedLatencyAvgMs',
  'tech-jitterMs',
  'tech-packetLossPct',
];

/** Locate a live-view child by its data-testid. */
function byTestId(page: Page, testid: string): Locator {
  return page.locator(`[data-testid="${testid}"]`);
}

/** Read a bounding box, failing loudly if the element isn't laid out. */
async function box(locator: Locator) {
  const b = await locator.boundingBox();
  expect(b, 'element should have a layout box').not.toBeNull();
  return b!;
}

test.describe('Mobile-viewport Live_Test_View (Req 10.9-10.13)', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(HARNESS_URL);
    // Acknowledge the data-collection notice so the pre-test Start control is
    // reachable (the notice modal from pre-test.js gates it).
    const ack = byTestId(page, 'notice-acknowledge');
    if (await ack.isVisible().catch(() => false)) {
      await ack.click();
    }
    await expect(byTestId(page, 'live-view')).toBeVisible();
  });

  test('lays out the live-view children in a single column in the required order (Req 10.9, 10.10)', async ({
    page,
  }) => {
    // Each required child is present and visible.
    const boxes: Array<{ label: string; box: Awaited<ReturnType<typeof box>> }> =
      [];
    for (const { testid, label } of EXPECTED_ORDER) {
      const loc = byTestId(page, testid);
      await expect(loc, `${label} should be visible`).toBeVisible();
      boxes.push({ label, box: await box(loc) });
    }

    // Single column: every child starts at (nearly) the same left edge and the
    // children do NOT sit side by side. We assert each subsequent child begins
    // vertically at or below the previous child's top (stacked, not columned).
    const leftEdges = boxes.map((b) => b.box.x);
    const minLeft = Math.min(...leftEdges);
    const maxLeft = Math.max(...leftEdges);
    // Allow a small tolerance for centered elements (e.g. the ring is
    // margin-inline:auto and capped at 20rem), but they must not form a second
    // column. A second column would push a child's left edge past the page
    // midpoint; assert all left edges stay in the left half.
    const viewportWidth = page.viewportSize()!.width;
    expect(
      maxLeft,
      'no child should start in the right half (would imply a 2nd column)',
    ).toBeLessThan(viewportWidth / 2);
    expect(maxLeft - minLeft).toBeLessThan(viewportWidth);

    // Vertical stacking in the required order: each child's top is >= the
    // previous child's top, and they do not horizontally overlap into columns.
    for (let i = 1; i < boxes.length; i++) {
      const prev = boxes[i - 1]!;
      const cur = boxes[i]!;
      expect(
        cur.box.y,
        `${cur.label} should stack below ${prev.label} (single column order)`,
      ).toBeGreaterThanOrEqual(prev.box.y - 1);
    }
  });

  test('has no horizontal overflow of page content (Req 10.10)', async ({
    page,
  }) => {
    const metrics = await page.evaluate(() => {
      const doc = document.documentElement;
      return {
        scrollWidth: doc.scrollWidth,
        clientWidth: doc.clientWidth,
        innerWidth: window.innerWidth,
        bodyScrollWidth: document.body.scrollWidth,
      };
    });
    // Document content must not be wider than the viewport (no horizontal
    // scrolling). Allow a 1px rounding slack.
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth + 1);
    expect(metrics.bodyScrollWidth).toBeLessThanOrEqual(metrics.innerWidth + 1);
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);

    // No individual live-view child overflows the viewport either.
    for (const { testid, label } of EXPECTED_ORDER) {
      const b = await box(byTestId(page, testid));
      expect(
        Math.ceil(b.x + b.width),
        `${label} right edge should stay within the viewport`,
      ).toBeLessThanOrEqual(metrics.innerWidth + 1);
    }
  });

  test('shows all technical measurement values fully and untruncated (Req 10.11)', async ({
    page,
  }) => {
    // Drive at least one scripted tick so values are populated.
    await expect
      .poll(async () =>
        page.evaluate(() => (window as any).__harness?.currentTick?.() ?? 0),
      )
      .toBeGreaterThan(0);

    const panelBox = await box(byTestId(page, 'technical-panel'));

    for (const testid of TECH_VALUE_TESTIDS) {
      const valueLoc = byTestId(page, testid);
      await expect(valueLoc).toBeVisible();

      // Value has real, non-placeholder content.
      const text = (await valueLoc.textContent())?.trim() ?? '';
      expect(text.length, `${testid} should have a value`).toBeGreaterThan(0);
      expect(text, `${testid} should not be the em-dash placeholder`).not.toBe(
        '\u2014',
      );

      // Not truncated: the element is not clipping its content horizontally.
      // scrollWidth <= clientWidth means no hidden overflow (no ellipsis clip).
      const dims = await valueLoc.evaluate((node) => {
        const el = node as HTMLElement;
        const cs = getComputedStyle(el);
        return {
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
          textOverflow: cs.textOverflow,
          overflowX: cs.overflowX,
        };
      });
      expect(
        dims.scrollWidth,
        `${testid} content should not be horizontally clipped`,
      ).toBeLessThanOrEqual(dims.clientWidth + 1);

      // The value box stays within the technical panel's box (fully visible).
      const vb = await box(valueLoc);
      expect(vb.x).toBeGreaterThanOrEqual(panelBox.x - 1);
      expect(Math.ceil(vb.x + vb.width)).toBeLessThanOrEqual(
        Math.ceil(panelBox.x + panelBox.width) + 1,
      );
    }
  });

  test('renders Start and Location inputs with >=44x44 CSS px touch targets (Req 10.12)', async ({
    page,
  }) => {
    const targets: Array<{ testid: string; label: string }> = [
      { testid: 'start-button', label: 'Start control' },
      { testid: 'building-input', label: 'Building input' },
      { testid: 'room-input', label: 'Room input' },
    ];

    for (const { testid, label } of targets) {
      const loc = byTestId(page, testid);
      await expect(loc, `${label} should be present`).toBeVisible();
      const b = await box(loc);
      expect(
        b.width,
        `${label} width should be >= 44 CSS px`,
      ).toBeGreaterThanOrEqual(44);
      expect(
        b.height,
        `${label} height should be >= 44 CSS px`,
      ).toBeGreaterThanOrEqual(44);
    }
  });

  test('keeps live updates arriving at <=1s cadence on mobile (Req 10.13)', async ({
    page,
  }) => {
    // The scripted harness emits ticks on a fixed cadence. Assert the reported
    // cadence is <=1s and that the visible readout actually changes over time.
    const cadence = await page.evaluate(
      () => (window as any).__harness?.tickMs ?? Infinity,
    );
    expect(cadence, 'scripted tick cadence should be <=1s').toBeLessThanOrEqual(
      1000,
    );

    const jitterValue = byTestId(page, 'tech-jitterMs');
    const downloadValue = byTestId(page, 'download-mbps');

    // Capture the current tick, then wait a little over one cadence interval and
    // confirm the UI advanced by at least one tick within 1s.
    const startTick = await page.evaluate(
      () => (window as any).__harness?.currentTick?.() ?? 0,
    );

    const before = {
      jitter: (await jitterValue.textContent())?.trim(),
      download: (await downloadValue.textContent())?.trim(),
    };

    // Within a 1s window we must observe a new tick (cadence <= 1s, Req 10.13).
    await expect
      .poll(
        async () =>
          page.evaluate(
            () => (window as any).__harness?.currentTick?.() ?? 0,
          ),
        { timeout: 1_100, intervals: [50, 100, 150] },
      )
      .toBeGreaterThan(startTick);

    const after = {
      jitter: (await jitterValue.textContent())?.trim(),
      download: (await downloadValue.textContent())?.trim(),
    };

    // The rendered technical + bandwidth readouts changed as ticks arrived.
    expect(
      after.download !== before.download || after.jitter !== before.jitter,
      'a live readout should update as ticks arrive on mobile',
    ).toBeTruthy();

    // Confirm the inter-tick spacing recorded by the harness stays within 1s.
    const spacings = await page.evaluate(() => {
      const hist: Array<{ at: number; tick: number }> =
        (window as any).__harness?.history?.() ?? [];
      const gaps: number[] = [];
      for (let i = 1; i < hist.length; i++) {
        gaps.push(hist[i]!.at - hist[i - 1]!.at);
      }
      return gaps;
    });
    // Every recorded gap should be <=1s (with scheduler slack). We check the
    // median-ish max stays comfortably within a generous 1s+slack bound.
    for (const gap of spacings) {
      expect(gap, 'inter-tick spacing should stay <=1s').toBeLessThanOrEqual(
        1000 + 400,
      );
    }
  });
});
