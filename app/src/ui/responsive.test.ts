import { describe, it, expect } from 'vitest';
import {
  MOBILE_MAX_WIDTH,
  TABLET_MAX_WIDTH,
  selectLayout,
  canvasPixelSize,
} from './responsive.js';

/**
 * Unit tests for the responsive layout pure logic (Task 14.6).
 *
 * Requirements 10.9, 10.10, 10.13. These cover concrete examples and edge
 * cases for the breakpoint selection (`selectLayout`) and the canvas-sizing
 * helper (`canvasPixelSize`). The universal Property 25 (`selectLayout` is
 * total and single-valued over all widths) is covered separately in the
 * property test added by Task 14.7.
 */

describe('selectLayout (Req 10.9)', () => {
  it('returns "mobile" at and below the 480px breakpoint', () => {
    expect(selectLayout(0)).toBe('mobile');
    expect(selectLayout(320)).toBe('mobile');
    expect(selectLayout(479)).toBe('mobile');
    expect(selectLayout(MOBILE_MAX_WIDTH)).toBe('mobile');
  });

  it('returns "tablet" just above 480px and at the 768px breakpoint', () => {
    expect(selectLayout(MOBILE_MAX_WIDTH + 1)).toBe('tablet');
    expect(selectLayout(600)).toBe('tablet');
    expect(selectLayout(767)).toBe('tablet');
    expect(selectLayout(TABLET_MAX_WIDTH)).toBe('tablet');
  });

  it('returns "desktop" above the 768px breakpoint', () => {
    expect(selectLayout(TABLET_MAX_WIDTH + 1)).toBe('desktop');
    expect(selectLayout(1024)).toBe('desktop');
    expect(selectLayout(1920)).toBe('desktop');
  });

  it('treats the boundaries exactly (480 mobile, 481 tablet, 768 tablet, 769 desktop)', () => {
    expect(selectLayout(480)).toBe('mobile');
    expect(selectLayout(481)).toBe('tablet');
    expect(selectLayout(768)).toBe('tablet');
    expect(selectLayout(769)).toBe('desktop');
  });

  it('handles fractional widths near the boundaries', () => {
    expect(selectLayout(480.5)).toBe('tablet');
    expect(selectLayout(768.5)).toBe('desktop');
  });
});

describe('canvasPixelSize (Req 10.10, 10.13)', () => {
  it('multiplies the container width by the device pixel ratio', () => {
    expect(canvasPixelSize(300, 2)).toEqual({ css: 300, device: 600 });
    expect(canvasPixelSize(200, 3)).toEqual({ css: 200, device: 600 });
  });

  it('defaults the device pixel ratio to 1', () => {
    expect(canvasPixelSize(340)).toEqual({ css: 340, device: 340 });
  });

  it('floors a fractional container width and rounds the device size', () => {
    expect(canvasPixelSize(300.7, 1)).toEqual({ css: 300, device: 300 });
    expect(canvasPixelSize(300, 1.5)).toEqual({ css: 300, device: 450 });
    // css floored to 300, device = round(300 * 2.5) = 750
    expect(canvasPixelSize(300.9, 2.5)).toEqual({ css: 300, device: 750 });
  });

  it('never exceeds the container width in CSS pixels (no horizontal overflow)', () => {
    for (const width of [120, 375, 480, 768, 1000]) {
      for (const dpr of [1, 1.5, 2, 3]) {
        const { css } = canvasPixelSize(width, dpr);
        expect(css).toBeLessThanOrEqual(width);
      }
    }
  });

  it('sanitizes non-positive or non-finite container widths to zero', () => {
    expect(canvasPixelSize(0, 2)).toEqual({ css: 0, device: 0 });
    expect(canvasPixelSize(-100, 2)).toEqual({ css: 0, device: 0 });
    expect(canvasPixelSize(Number.NaN, 2)).toEqual({ css: 0, device: 0 });
    expect(canvasPixelSize(Number.POSITIVE_INFINITY, 2)).toEqual({
      css: 0,
      device: 0,
    });
  });

  it('falls back to a device pixel ratio of 1 for invalid ratios', () => {
    expect(canvasPixelSize(300, 0)).toEqual({ css: 300, device: 300 });
    expect(canvasPixelSize(300, -2)).toEqual({ css: 300, device: 300 });
    expect(canvasPixelSize(300, Number.NaN)).toEqual({ css: 300, device: 300 });
  });
});
