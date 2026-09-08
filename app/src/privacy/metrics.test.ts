import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  formatMetric,
  bpsToMbps,
  METRIC_SPECS,
  type MetricKind,
} from './metrics.js';

const METRIC_KINDS: readonly MetricKind[] = [
  'bandwidth',
  'latency',
  'jitter',
  'loss',
];

/**
 * Count the number of decimal places in a number's canonical string form.
 * Integers and values whose fractional part rounds away yield 0.
 */
function decimalPlaces(n: number): number {
  if (Number.isInteger(n)) {
    return 0;
  }
  const str = n.toString();
  // Scientific notation is not expected for values within the metric ranges,
  // but guard against it so the property fails loudly rather than silently.
  if (str.includes('e') || str.includes('E')) {
    return Number.POSITIVE_INFINITY;
  }
  const dot = str.indexOf('.');
  return dot === -1 ? 0 : str.length - dot - 1;
}

describe('metrics: formatting and units (Properties 3, 4)', () => {
  // Feature: txst-speedtest-portal, Property 3: Metric formatting rounds and stays in range
  it('formatMetric rounds within tolerance, respects decimals, and stays in range', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...METRIC_KINDS),
        // Generate raw values inside each metric's range (the widest bounds
        // across all kinds cover every kind; per-kind clamping below keeps
        // each draw within its own [min, max]).
        fc.double({ min: 0, max: 100000, noNaN: true }),
        (kind, rawWithinWidest) => {
          const spec = METRIC_SPECS[kind];
          // Constrain the raw value into this metric's own range so we exercise
          // the "raw value within a metric's range" precondition.
          const raw = spec.min + (rawWithinWidest % (spec.max - spec.min));
          const clampedRaw = Math.min(Math.max(raw, spec.min), spec.max);

          const formatted = formatMetric(clampedRaw, kind);

          // Stays within [min, max].
          expect(formatted).toBeGreaterThanOrEqual(spec.min);
          expect(formatted).toBeLessThanOrEqual(spec.max);

          // Within rounding tolerance of the input (half a unit in the last
          // place, plus a small epsilon for binary float representation).
          const tolerance = 0.5 * 10 ** -spec.decimals + 1e-9;
          expect(Math.abs(formatted - clampedRaw)).toBeLessThanOrEqual(
            tolerance,
          );

          // No more than the metric's decimal places.
          expect(decimalPlaces(formatted)).toBeLessThanOrEqual(spec.decimals);
        },
      ),
      { numRuns: 200 },
    );
  });

  // Feature: txst-speedtest-portal, Property 4: Unit and range invariants hold
  it('bpsToMbps is non-negative and equals bps/1e6; latency/jitter/loss invariants hold', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 1e12, noNaN: true }),
        // A raw latency/jitter value that may drift outside the range.
        fc.double({ min: -1000, max: 70000, noNaN: true }),
        // A raw loss value that may drift outside [0, 100].
        fc.double({ min: -50, max: 200, noNaN: true }),
        (bps, rawLatency, rawLoss) => {
          // bpsToMbps equals bps/1e6 exactly and is non-negative for bps >= 0.
          const mbps = bpsToMbps(bps);
          expect(mbps).toBe(bps / 1e6);
          expect(mbps).toBeGreaterThanOrEqual(0);

          // Latency and jitter stay non-negative ms after formatting/clamping.
          const latency = formatMetric(rawLatency, 'latency');
          const jitter = formatMetric(rawLatency, 'jitter');
          expect(latency).toBeGreaterThanOrEqual(0);
          expect(jitter).toBeGreaterThanOrEqual(0);

          // Loss stays within [0, 100] after clamping.
          const loss = formatMetric(rawLoss, 'loss');
          expect(loss).toBeGreaterThanOrEqual(0);
          expect(loss).toBeLessThanOrEqual(100);
        },
      ),
      { numRuns: 200 },
    );
  });
});
