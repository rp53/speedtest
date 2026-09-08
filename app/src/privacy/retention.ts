/**
 * Data retention: expiry selection and the scheduled sweep.
 *
 * The privacy module owns the retention job (see this package's module
 * docstring). When a retention period is configured, each Test_Result whose
 * timestamp is older than `RETENTION_DAYS` must be removed within 24 hours of
 * it exceeding that period (Req 9.5, Property 21).
 *
 * Task 17.1. Requirements: 9.5.
 *
 * Two seams live here:
 *  - {@link isExpired} — the pure selection predicate (`now - ts > retentionDays`),
 *    directly unit- and property-testable (Property 21). This is the whole of
 *    the "which rows are expired" decision, isolated from any I/O.
 *  - {@link startRetentionSweep} — the scheduler wrapper. It runs a sweep on a
 *    fixed interval (bounded well under 24h) and delegates the actual selection
 *    and deletion to an injected {@link RetentionRepository}. The concrete
 *    repository backed by the parameterized DAL is built by Task 3.3 / 9.x; the
 *    sweep is written against the interface so it stays testable and decoupled
 *    from the not-yet-built data access layer.
 */

/** Milliseconds in one day. Retention windows are expressed in whole days. */
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Default interval between retention sweeps.
 *
 * Req 9.5 bounds removal at "within 24 hours" of a result exceeding the
 * retention period. Sweeping once per hour keeps the worst-case removal lag
 * (interval + a result aging past the boundary just after a sweep) comfortably
 * under the 24h bound while keeping the delete volume per pass small. Callers
 * may override this via {@link RetentionSweepOptions.intervalMs}.
 */
export const DEFAULT_RETENTION_SWEEP_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Decide whether a stored result has exceeded the retention window.
 *
 * A result is expired if and only if the elapsed time since its timestamp is
 * strictly greater than the retention window: `now - ts > retentionDays`
 * (Req 9.5, Property 21). The comparison is strict, so a result exactly at the
 * boundary (`now - ts === retentionDays`) is NOT yet expired.
 *
 * Pure function: it reads only its arguments and returns a boolean; it performs
 * no I/O and mutates nothing. `ts` and `now` are `Date`s (millisecond epoch);
 * `retentionDays` is a non-negative number of days (fractional days are
 * honored, so `0.5` means twelve hours).
 *
 * @param ts            The stored Test_Result timestamp.
 * @param now           The reference "current" time for the comparison.
 * @param retentionDays The configured retention window, in days.
 * @returns `true` iff `now - ts > retentionDays`.
 */
export function isExpired(ts: Date, now: Date, retentionDays: number): boolean {
  const ageMs = now.getTime() - ts.getTime();
  const windowMs = retentionDays * MS_PER_DAY;
  return ageMs > windowMs;
}

/**
 * Repository seam the scheduled sweep deletes through.
 *
 * The sweep does not know how rows are stored or queried; it only needs a way
 * to delete every result that has exceeded the retention window as of a given
 * reference time. The concrete implementation is provided by the data access
 * layer (Task 3.3 / 9.x), which is expected to push the expiry predicate down
 * into SQL for efficiency, for example:
 *
 * ```sql
 * DELETE FROM test_results
 * WHERE timestamp < ($1::timestamptz - ($2 || ' days')::interval);
 * ```
 *
 * where `$1` is `now` and `$2` is `retentionDays`. The `<` there is the SQL
 * mirror of {@link isExpired}'s strict `now - ts > retentionDays`. The DAL
 * implementation MUST select exactly the rows for which
 * `isExpired(row.timestamp, now, retentionDays)` holds — no more, no fewer
 * (Property 21).
 */
export interface RetentionRepository {
  /**
   * Delete every Test_Result whose timestamp has exceeded the retention window
   * relative to `now`, i.e. every row for which
   * `isExpired(row.timestamp, now, retentionDays)` is `true`.
   *
   * @param now           The reference time for the sweep.
   * @param retentionDays The configured retention window, in days.
   * @returns The number of rows deleted.
   */
  deleteExpired(now: Date, retentionDays: number): Promise<number>;
}

/** Options for {@link startRetentionSweep}. */
export interface RetentionSweepOptions {
  /**
   * Interval between sweeps, in milliseconds. Must be a positive value that
   * keeps the worst-case removal lag within the 24h bound (Req 9.5). Defaults
   * to {@link DEFAULT_RETENTION_SWEEP_INTERVAL_MS} (one hour).
   */
  intervalMs?: number;
  /**
   * Clock source, injected for testability. Defaults to `() => new Date()`.
   * Each sweep reads a fresh `now` from this function so the expiry boundary
   * advances with wall-clock time.
   */
  now?: () => Date;
  /**
   * Called if a sweep's `deleteExpired` rejects. Defaults to a no-op. A sweep
   * failure never stops the scheduler; the next tick retries. Wire this to the
   * application logger so a failed sweep is recorded.
   */
  onError?: (error: unknown) => void;
  /**
   * Whether to run one sweep immediately when the scheduler starts, rather than
   * waiting a full interval. Defaults to `false`.
   */
  runImmediately?: boolean;
}

/** Handle returned by {@link startRetentionSweep} to stop the scheduler. */
export interface RetentionSweepHandle {
  /**
   * Stop the scheduler. Cancels the interval so no further sweeps are started.
   * A sweep already in flight is allowed to finish. Idempotent.
   */
  stop(): void;
  /**
   * Run a single sweep now, out of band from the interval, and resolve with the
   * number of rows deleted. Errors are propagated to the caller here (they are
   * only routed to `onError` for interval-driven sweeps). Useful for tests and
   * for triggering an immediate sweep on demand.
   */
  runOnce(): Promise<number>;
}

/**
 * Start the scheduled retention sweep.
 *
 * Runs {@link RetentionRepository.deleteExpired} on a fixed interval (default
 * hourly, always well under the 24h bound of Req 9.5), reading a fresh `now`
 * from the injected clock each pass so the expiry boundary tracks wall-clock
 * time. The scheduler owns only the timing and error routing; the decision of
 * which rows are expired lives in {@link isExpired} (mirrored in the
 * repository's SQL), keeping this wrapper decoupled from the data access layer.
 *
 * Callers are expected to start this only when `RETENTION_DAYS` is configured
 * (retention runs only when a period is set — Req 9.5); `retentionDays` is
 * passed through to the repository on every sweep.
 *
 * Overlap is avoided: if a sweep is still running when the next interval fires,
 * that tick is skipped rather than starting a concurrent delete.
 *
 * @param repository    The deletion seam (provided by the DAL, Task 3.3 / 9.x).
 * @param retentionDays The configured retention window, in days.
 * @param options       Interval, clock, error handler, and immediate-run flag.
 * @returns A handle to stop the scheduler or trigger an out-of-band sweep.
 */
export function startRetentionSweep(
  repository: RetentionRepository,
  retentionDays: number,
  options: RetentionSweepOptions = {},
): RetentionSweepHandle {
  const intervalMs = options.intervalMs ?? DEFAULT_RETENTION_SWEEP_INTERVAL_MS;
  const now = options.now ?? (() => new Date());
  const onError = options.onError ?? (() => {});

  let running = false;

  const runOnce = async (): Promise<number> => {
    return repository.deleteExpired(now(), retentionDays);
  };

  const tick = (): void => {
    // Skip this tick if the previous sweep has not finished, to avoid
    // overlapping deletes against the same window.
    if (running) {
      return;
    }
    running = true;
    runOnce()
      .catch((error: unknown) => {
        onError(error);
        return 0;
      })
      .finally(() => {
        running = false;
      });
  };

  const timer = setInterval(tick, intervalMs);
  // Do not keep the process alive solely for the retention timer; graceful
  // shutdown (Req 7.7) and the normal request lifecycle drive liveness.
  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  if (options.runImmediately) {
    tick();
  }

  return {
    stop(): void {
      clearInterval(timer);
    },
    runOnce,
  };
}
