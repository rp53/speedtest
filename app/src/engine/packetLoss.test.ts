import { describe, it } from 'vitest';
import fc from 'fast-check';
import { packetLossPct } from './index';

/**
 * Property-based tests for the derived packet-loss metric (Task 6.2).
 *
 * Requirement 1.6: packet loss is reported as `failed / total * 100`, a bounded
 * percentage in `[0, 100]` that is monotonically non-decreasing in `failed`
 * for a fixed `total`.
 */
describe('packetLossPct', () => {
  // Feature: txst-speedtest-portal, Property 1: Packet loss is a bounded percentage
  it('equals failed/total*100, stays within [0,100], and is monotonic in failed', () => {
    fc.assert(
      fc.property(
        // total > 0, and a fraction used to derive two ordered failed counts
        // f1 <= f2 both in [0, total].
        fc.integer({ min: 1, max: 1_000_000 }).chain((total) =>
          fc
            .tuple(
              fc.integer({ min: 0, max: total }),
              fc.integer({ min: 0, max: total }),
            )
            .map(([a, b]) => {
              const f1 = Math.min(a, b);
              const f2 = Math.max(a, b);
              return { total, f1, f2 };
            }),
        ),
        ({ total, f1, f2 }) => {
          const EPS = 1e-9;

          // Exact value: equals failed/total*100 within float tolerance.
          const expected1 = (f1 / total) * 100;
          const actual1 = packetLossPct(f1, total);
          const actual2 = packetLossPct(f2, total);
          if (Math.abs(actual1 - expected1) > EPS) {
            return false;
          }

          // Bounded percentage: lies in [0.0, 100.0].
          if (actual1 < 0 || actual1 > 100) {
            return false;
          }
          if (actual2 < 0 || actual2 > 100) {
            return false;
          }

          // Monotonic non-decreasing in failed: f1 <= f2 => pct(f1) <= pct(f2)
          // (allow float tolerance on the boundary).
          return actual1 <= actual2 + EPS;
        },
      ),
      { numRuns: 100 },
    );
  });
});
