import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { resolveRange, DEFAULT_TREND_WINDOW_MS } from './trends';

/**
 * Property-based tests for trend range defaulting and validation (Task 10.4).
 *
 * These cover the pure `resolveRange(from, to, now)` logic from `trends.ts`:
 *  - Property 14 (Req 4.4): absent bounds default to the last 30 days.
 *  - Property 15 (Req 4.5): a range is rejected iff `from > to`.
 */

describe('resolveRange range defaulting', () => {
  // Feature: txst-speedtest-portal, Property 14: Absent time range defaults to the last 30 days
  it('defaults absent bounds to [now - 30 days, now]', () => {
    fc.assert(
      fc.property(
        // Any instant, kept well inside the safe Date range so `now - 30d`
        // never underflows.
        fc.integer({ min: DEFAULT_TREND_WINDOW_MS, max: 8.64e15 }),
        // Which of the two bounds are absent, and whether via null or undefined.
        fc.constantFrom<null | undefined>(null, undefined),
        fc.constantFrom<null | undefined>(null, undefined),
        (nowMs, absentFrom, absentTo) => {
          const now = new Date(nowMs);
          const expectedFrom = nowMs - DEFAULT_TREND_WINDOW_MS;

          // Both bounds absent -> exactly [now - 30d, now].
          const both = resolveRange(absentFrom, absentTo, now);
          expect(both.ok).toBe(true);
          if (both.ok) {
            expect(both.from.getTime()).toBe(expectedFrom);
            expect(both.to.getTime()).toBe(nowMs);
          }

          // `from` absent independently: `to` supplied at/after the default
          // start so the range stays valid, and the resolved `from` is now-30d.
          const suppliedTo = new Date(nowMs);
          const fromAbsent = resolveRange(absentFrom, suppliedTo, now);
          expect(fromAbsent.ok).toBe(true);
          if (fromAbsent.ok) {
            expect(fromAbsent.from.getTime()).toBe(expectedFrom);
            expect(fromAbsent.to.getTime()).toBe(nowMs);
          }

          // `to` absent independently: resolved `to` is exactly now, `from`
          // preserved as supplied.
          const suppliedFrom = new Date(expectedFrom);
          const toAbsent = resolveRange(suppliedFrom, absentTo, now);
          expect(toAbsent.ok).toBe(true);
          if (toAbsent.ok) {
            expect(toAbsent.from.getTime()).toBe(expectedFrom);
            expect(toAbsent.to.getTime()).toBe(nowMs);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe('resolveRange range validation', () => {
  // Feature: txst-speedtest-portal, Property 15: Invalid time ranges are rejected
  it('rejects with invalid_time_range iff from > to (and accepts from === to)', () => {
    const SAFE_MS = 8.64e15;
    fc.assert(
      fc.property(
        fc.integer({ min: -SAFE_MS, max: SAFE_MS }),
        // Non-negative delta lets us build pairs that straddle the from===to
        // boundary: sometimes from<=to, sometimes from>to.
        fc.integer({ min: 0, max: SAFE_MS }),
        fc.boolean(),
        (anchorMs, deltaMs, fromIsLater) => {
          // Clamp the second endpoint back into the safe Date range.
          const otherMs = fromIsLater
            ? Math.max(anchorMs - deltaMs, -SAFE_MS)
            : Math.min(anchorMs + deltaMs, SAFE_MS);

          const from = new Date(anchorMs);
          const to = new Date(otherMs);
          // `now` is irrelevant when both bounds are supplied.
          const now = new Date(0);

          const result = resolveRange(from, to, now);
          const shouldReject = anchorMs > otherMs;

          if (shouldReject) {
            expect(result.ok).toBe(false);
            if (!result.ok) {
              expect(result.error).toBe('invalid_time_range');
            }
          } else {
            // from <= to (including from === to) is accepted with bounds preserved.
            expect(result.ok).toBe(true);
            if (result.ok) {
              expect(result.from.getTime()).toBe(anchorMs);
              expect(result.to.getTime()).toBe(otherMs);
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  // Feature: txst-speedtest-portal, Property 15: Invalid time ranges are rejected
  it('accepts a zero-width range where from === to', () => {
    fc.assert(
      fc.property(fc.integer({ min: -8.64e15, max: 8.64e15 }), (ms) => {
        const d = new Date(ms);
        const result = resolveRange(new Date(ms), new Date(ms), new Date(0));
        expect(result.ok).toBe(true);
        if (result.ok) {
          expect(result.from.getTime()).toBe(d.getTime());
          expect(result.to.getTime()).toBe(d.getTime());
        }
      }),
      { numRuns: 100 },
    );
  });
});
