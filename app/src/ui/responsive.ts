/**
 * Responsive / mobile layout pure logic (Task 14.6).
 *
 * The Live_Test_View adapts across desktop, tablet, and Mobile_Viewport
 * (<=480 CSS px) widths (Req 10.9). The breakpoint decision — which layout
 * arrangement to apply for a given viewport width — is isolated into the pure
 * function {@link selectLayout} so it is directly unit-testable (Property 25)
 * and cannot drift from the CSS: the media queries in
 * `public/app/responsive.css` mirror these exact breakpoints (480px, 768px).
 *
 * A small companion, {@link canvasPixelSize}, computes the device-pixel drawing
 * buffer size for the latency ring and live chart `<canvas>` elements so they
 * scale to their container width and `devicePixelRatio` and never overflow
 * horizontally on narrow screens (Req 10.10, 10.13). It is pure so the sizing
 * math is verifiable independent of the DOM.
 *
 * Requirements: 10.9, 10.10, 10.11, 10.12, 10.13
 */

/**
 * The layout arrangements the Live_Test_View can render.
 *
 * `'desktop'` keeps the LibreQoS-style symmetric two-column layout;
 * `'tablet'` and `'mobile'` collapse to a single vertical column (design.md
 * "Responsive / Mobile Layout").
 */
export type Layout = 'mobile' | 'tablet' | 'desktop';

/** Phone-class breakpoint: widths at or below this are `'mobile'` (Req 10.9). */
export const MOBILE_MAX_WIDTH = 480;

/**
 * Tablet breakpoint: widths above {@link MOBILE_MAX_WIDTH} and at or below this
 * are `'tablet'`; wider widths are `'desktop'`.
 */
export const TABLET_MAX_WIDTH = 768;

/**
 * Select the layout arrangement for a viewport width (Property 25).
 *
 * The mapping is total (defined for every width) and single-valued (returns
 * exactly one layout):
 *
 *  - `'mobile'`  iff `viewportWidth <= 480`;
 *  - `'tablet'`  iff `480 < viewportWidth <= 768`;
 *  - `'desktop'` iff `viewportWidth > 768`.
 *
 * The view calls this to pick which arrangement to apply, isolating the
 * breakpoint decision from CSS/rendering. The CSS media queries in
 * `public/app/responsive.css` use these same thresholds.
 *
 * @param viewportWidth The viewport width in CSS pixels.
 * @returns The layout to apply for that width.
 */
export function selectLayout(viewportWidth: number): Layout {
  if (viewportWidth <= MOBILE_MAX_WIDTH) return 'mobile';
  if (viewportWidth <= TABLET_MAX_WIDTH) return 'tablet';
  return 'desktop';
}

/**
 * The integer drawing-buffer dimensions for a square visualization `<canvas>`.
 *
 * `css` is the CSS pixel size the canvas occupies (equal to its container
 * width); `device` is the backing-store size in device pixels
 * (`css * devicePixelRatio`, rounded) that the `width`/`height` attributes
 * should be set to for crisp rendering on high-DPI screens.
 */
export interface CanvasPixelSize {
  /** CSS pixel size the canvas box occupies (its container width). */
  css: number;
  /** Backing-store size in device pixels (`css * dpr`, rounded). */
  device: number;
}

/**
 * Compute the CSS and device-pixel size for a square visualization canvas
 * (latency ring, live chart) that fills its container width (Req 10.10,
 * 10.13).
 *
 * The canvas is laid out at `css` CSS pixels wide (its container width, so it
 * never overflows) and its drawing buffer is set to `device = css * dpr`
 * pixels, scaled back down via CSS for crispness. Inputs are sanitized so the
 * result is always a valid, non-negative integer size:
 *
 *  - a non-finite or non-positive `containerWidth` yields size `0`;
 *  - a non-finite or non-positive `dpr` falls back to `1`;
 *  - the CSS size is floored to a whole pixel and the device size is rounded.
 *
 * @param containerWidth The container width in CSS pixels.
 * @param dpr            The device pixel ratio (typically `window.devicePixelRatio`); defaults to `1`.
 * @returns The `{ css, device }` pixel sizes for the canvas.
 */
export function canvasPixelSize(
  containerWidth: number,
  dpr = 1,
): CanvasPixelSize {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) {
    return { css: 0, device: 0 };
  }
  const ratio = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const css = Math.floor(containerWidth);
  const device = Math.round(css * ratio);
  return { css, device };
}
