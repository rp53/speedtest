/**
 * Trend / reporting API pure logic (Task 10.1).
 *
 * This module owns the *pure*, side-effect-free logic behind the trend/reporting
 * API (design.md "Trend / Reporting API"). It is deliberately separated from the
 * `GET /api/trends` HTTP handler (Task 10.2) and from the aggregation SQL, which
 * lives in the data access layer (`db/testResults.ts` — `trendByBuilding`), so
 * the range-resolution rules can be unit- and property-tested in isolation
 * (Properties 14, 15).
 *
 * Range-resolution rules (Req 4.3, 4.4, 4.5):
 *  - Both ends of the range are inclusive: the aggregation includes results with
 *    `timestamp >= from AND timestamp <= to` (Req 4.3). The inclusivity itself is
 *    enforced by the SQL in `trendByBuilding`; this module only decides the
 *    concrete `from`/`to` bounds handed to it.
 *  - When either `from` or `to` is absent, apply the default window of the most
 *    recent 30 days: `[now - 30 days, now]` (Req 4.4).
 *  - Reject the request with `invalid_time_range` *iff* the resolved `from` is
 *    strictly later than the resolved `to` (Req 4.5). A zero-width range
 *    (`from === to`) is valid.
 *
 * The aggregation shape (group by building, count + 2-decimal averages, ordered
 * by `avg_dl_mbps` ascending — Req 4.2, 4.6) is produced by
 * `trendByBuilding`; the HTTP handler (Task 10.2) composes `resolveRange` with
 * that DAL call.
 *
 * Requirements: 4.2, 4.3, 4.4, 4.5, 4.6
 */

/** Number of milliseconds in the default 30-day trend window (Req 4.4). */
export const DEFAULT_TREND_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/** The error code returned when the requested range is invalid (Req 4.5). */
export const INVALID_TIME_RANGE = 'invalid_time_range' as const;

/**
 * A resolved, valid trend range. Both bounds are concrete `Date`s and satisfy
 * `from <= to`. Handed to `trendByBuilding(from, to)` unchanged.
 */
export interface ResolvedRange {
  ok: true;
  from: Date;
  to: Date;
}

/**
 * An invalid-range outcome. Carries the stable `invalid_time_range` code so the
 * HTTP handler (Task 10.2) can map it to `400 { "error": "invalid_time_range" }`
 * while preserving reporting state (Req 4.5).
 */
export interface InvalidRange {
  ok: false;
  error: typeof INVALID_TIME_RANGE;
}

/**
 * The outcome of {@link resolveRange}: either a resolved `[from, to]` range or an
 * `invalid_time_range` indication. Discriminated on `ok` so callers can narrow.
 */
export type RangeResolution = ResolvedRange | InvalidRange;

/**
 * Resolve the requested trend time range, applying the 30-day default and
 * rejecting inverted ranges.
 *
 * Pure: depends only on its arguments and returns a value — it performs no I/O,
 * reads no clock (the caller supplies `now`), and mutates nothing. This keeps it
 * directly property-testable (Properties 14, 15).
 *
 * Resolution:
 *  - Each bound defaults independently when omitted (`undefined`/`null`):
 *    `from` defaults to `now - 30 days` and `to` defaults to `now` (Req 4.4).
 *    When both are omitted, the resolved range is exactly `[now - 30 days, now]`.
 *  - After defaulting, if `from > to` the result is `invalid_time_range`
 *    (Req 4.5). `from === to` (a zero-width range) is accepted.
 *
 * The returned `Date`s are fresh copies, so callers cannot mutate the inputs
 * through the result.
 *
 * @param from The requested start of the range, or absent for the default.
 * @param to   The requested end of the range, or absent for the default.
 * @param now  The current instant, injected for testability.
 * @returns A {@link RangeResolution} — a resolved `{ from, to }` or an
 *          `invalid_time_range` indication.
 */
export function resolveRange(
  from: Date | null | undefined,
  to: Date | null | undefined,
  now: Date,
): RangeResolution {
  const resolvedFrom =
    from == null ? new Date(now.getTime() - DEFAULT_TREND_WINDOW_MS) : new Date(from.getTime());
  const resolvedTo = to == null ? new Date(now.getTime()) : new Date(to.getTime());

  // Reject iff the start is strictly after the end; a zero-width range is valid
  // (Req 4.5).
  if (resolvedFrom.getTime() > resolvedTo.getTime()) {
    return { ok: false, error: INVALID_TIME_RANGE };
  }

  return { ok: true, from: resolvedFrom, to: resolvedTo };
}
