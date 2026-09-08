/**
 * Metric formatting, unit conversion, and input validation helpers.
 *
 * These are the pure-logic seams for the portal's metric presentation and
 * Location/Ticket validation. They are consumed server-side by the results
 * submission API (range/length/format validation) and are directly unit- and
 * property-testable (see Properties 3, 4, 5, 6 in design.md).
 *
 * Task 4.3. Requirements: 1.7, 1.8, 1.12, 2.2, 2.6, 2.7.
 *
 * Metric bounds (design.md "Correctness Properties" / DDL "Type notes"):
 *  - download / upload bandwidth: 0.00 .. 100000.00 Mbps (2 decimals)
 *  - ping / jitter / idle & loaded latency: 0.00 .. 60000.00 ms (2 decimals)
 *  - packet loss: 0.0 .. 100.0 % (1 decimal)
 */

/**
 * The set of metric kinds the portal formats. Each kind carries its own
 * numeric bounds and decimal precision.
 */
export type MetricKind =
  | 'bandwidth'
  | 'latency'
  | 'jitter'
  | 'loss';

/** Bounds and precision for a metric kind. */
interface MetricSpec {
  /** Inclusive lower bound. */
  min: number;
  /** Inclusive upper bound. */
  max: number;
  /** Number of decimal places to round to. */
  decimals: number;
}

/**
 * Bounds and precision per metric kind.
 *
 * Bandwidth (download/upload) and latency/jitter round to 2 decimals; packet
 * loss rounds to 1 decimal (Req 1.7, 1.8). Bounds match the persistence schema
 * NUMERIC precisions in design.md.
 */
export const METRIC_SPECS: Readonly<Record<MetricKind, MetricSpec>> = {
  bandwidth: { min: 0, max: 100000, decimals: 2 },
  latency: { min: 0, max: 60000, decimals: 2 },
  jitter: { min: 0, max: 60000, decimals: 2 },
  loss: { min: 0, max: 100, decimals: 1 },
};

/**
 * Round a finite number to a fixed number of decimal places, half-up.
 *
 * Uses an epsilon-nudge to counter binary floating-point representation error
 * (e.g. so 1.005 rounds to 1.01 rather than 1.00) before truncating.
 *
 * @param value    The value to round. Must be finite.
 * @param decimals Non-negative number of decimal places.
 * @returns The value rounded to `decimals` places.
 */
function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  // Round with a tiny relative epsilon to make half-way cases stable.
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

/**
 * Format a raw metric value for display and persistence: clamp it into the
 * metric's valid range, then round to the metric's decimal precision.
 *
 * Clamping guarantees the result always lies within the metric's stated bounds
 * even if the raw measurement drifts slightly outside them; rounding enforces
 * the display precision (2 decimals for bandwidth/latency/jitter, 1 for loss).
 *
 * Non-finite inputs (NaN, +/-Infinity) are treated as out-of-range and clamped
 * to the nearest bound (NaN clamps to `min`).
 *
 * @param value The raw metric value.
 * @param kind  The metric kind, which selects the bounds and precision.
 * @returns The clamped, rounded metric value within `[min, max]`.
 */
export function formatMetric(value: number, kind: MetricKind): number {
  const spec = METRIC_SPECS[kind];
  let clamped: number;
  if (Number.isNaN(value)) {
    clamped = spec.min;
  } else if (value < spec.min) {
    clamped = spec.min;
  } else if (value > spec.max) {
    clamped = spec.max;
  } else {
    clamped = value;
  }
  // Rounding a clamped, in-range value keeps it within [min, max] because the
  // bounds themselves are exact at the target precision.
  return roundTo(clamped, spec.decimals);
}

/**
 * Convert a throughput measured in bits per second to megabits per second.
 *
 * Uses the decimal megabit convention (1 Mbps = 1e6 bps), matching how the
 * portal reports all bandwidth values (Req 1.12).
 *
 * @param bps Throughput in bits per second.
 * @returns Throughput in megabits per second (`bps / 1e6`).
 */
export function bpsToMbps(bps: number): number {
  return bps / 1e6;
}

/** Maximum accepted length for a Location field (building/room) (Req 2.2). */
export const LOCATION_MAX_LENGTH = 100;

/**
 * Validate a Location field (building or room identifier).
 *
 * Accepts the value if and only if its length is at most
 * {@link LOCATION_MAX_LENGTH} (100) characters (Req 2.2, 2.6). This mirrors the
 * exact bound enforced client- and server-side before a test may start.
 *
 * @param s The Location field value.
 * @returns `true` iff `s.length <= 100`.
 */
export function validateLocationField(s: string): boolean {
  return s.length <= LOCATION_MAX_LENGTH;
}

/**
 * Validate a Ticket_Number against the configured ticket-format pattern.
 *
 * Accepts the ticket if and only if it matches the pattern `p` (Req 2.7). The
 * pattern is anchored so it must match the entire string, not merely a
 * substring, giving the caller exact control over the accepted format via the
 * configured pattern.
 *
 * @param t The ticket string to validate.
 * @param p The configured ticket-format pattern. A string is compiled to a
 *          `RegExp`; a `RegExp` is used as provided.
 * @returns `true` iff `t` matches `p`.
 */
export function validateTicket(t: string, p: string | RegExp): boolean {
  let source: string;
  let flags = '';
  if (p instanceof RegExp) {
    source = p.source;
    // Preserve case-insensitivity etc., but drop global/sticky state which
    // would make `test` stateful across calls.
    flags = p.flags.replace(/[gy]/g, '');
  } else {
    source = p;
  }
  // Anchor to the whole string so the pattern describes the full ticket format.
  const anchored = new RegExp(`^(?:${source})$`, flags);
  return anchored.test(t);
}
