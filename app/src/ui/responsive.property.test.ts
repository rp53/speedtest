import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  MOBILE_MAX_WIDTH,
  TABLET_MAX_WIDTH,
  selectLayout,
  type Layout,
} from './responsive.js';

/**
 * Property test for the responsive layout pure logic (Task 14.7).
 *
 * Requirements 10.9, 10.10.
 *
 * The example-based coverage lives in `responsive.test.ts`; this file adds the
 * universal Property 25 over the whole width domain.
 */

// Feature: txst-speedtest-portal, Property 25: Responsive layout selection matches viewport width
describe('Property 25: Responsive layout selection matches viewport width (Req 10.9, 10.10)', () => {
  const LAYOUTS: readonly Layout[] = ['mobile', 'tablet', 'desktop'];

  it('selectLayout is total and single-valued, and matches the viewport breakpoints', () => {
    // Generate a broad range of widths: fractionals, negatives, very large
    // magnitudes, plus values that straddle the 480/768 breakpoints exactly.
    const width = fc.oneof(
      // Broad continuous range including fractionals, negatives, and large values.
      fc.double({ min: -1e9, max: 1e9, noNaN: true }),
      // Integers spanning the same range.
      fc.integer({ min: -1_000_000, max: 1_000_000 }),
      // Values densely straddling the two breakpoints (offset by up to +/-2,
      // including fractional offsets).
      fc
        .tuple(
          fc.constantFrom(MOBILE_MAX_WIDTH, TABLET_MAX_WIDTH),
          fc.double({ min: -2, max: 2, noNaN: true }),
        )
        .map(([bp, delta]) => bp + delta),
    );

    fc.assert(
      fc.property(width, (w) => {
        const result = selectLayout(w);

        // Total + single-valued: always exactly one of the three layouts.
        expect(LAYOUTS).toContain(result);

        // Matches the breakpoint definition (iff on each branch).
        if (w <= MOBILE_MAX_WIDTH) {
          expect(result).toBe('mobile');
        } else if (w <= TABLET_MAX_WIDTH) {
          expect(result).toBe('tablet');
        } else {
          expect(result).toBe('desktop');
        }

        // Deterministic / single-valued: same input always yields same output.
        expect(selectLayout(w)).toBe(result);
      }),
      { numRuns: 500 },
    );
  });
});
