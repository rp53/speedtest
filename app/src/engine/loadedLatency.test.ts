import { describe, it } from 'vitest';
import fc from 'fast-check';
import { loadedLatencyAvg } from './index';

/**
 * Property-based test for the derived loaded-latency average metric (Task 6.3).
 *
 * Requirement 1.8: the loaded-latency average is the arithmetic mean of the
 * download- and upload-phase loaded latencies, `(dl + ul) / 2`. By the mean
 * property the result always lies between the two inputs (inclusive).
 */
describe('loadedLatencyAvg', () => {
  // Feature: txst-speedtest-portal, Property 2: Loaded-latency average is the mean of the load phases
  it('equals (dl+ul)/2 within tolerance and lies between min and max of the inputs', () => {
    fc.assert(
      fc.property(
        // Non-negative, finite loaded latencies in ms for the two load phases.
        fc.double({ min: 0, max: 1e6, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0, max: 1e6, noNaN: true, noDefaultInfinity: true }),
        (dl, ul) => {
          const EPS = 1e-9;

          const actual = loadedLatencyAvg(dl, ul);
          const expected = (dl + ul) / 2;

          // Mean: equals (dl + ul) / 2 within float tolerance.
          if (Math.abs(actual - expected) > EPS) {
            return false;
          }

          // Lies between the two inputs (inclusive), allowing float tolerance
          // on the boundaries.
          const lo = Math.min(dl, ul);
          const hi = Math.max(dl, ul);
          return actual >= lo - EPS && actual <= hi + EPS;
        },
      ),
      { numRuns: 100 },
    );
  });
});
