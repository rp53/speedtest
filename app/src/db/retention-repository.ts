/**
 * Concrete {@link RetentionRepository} backed by the TLS PostgreSQL pool.
 *
 * The retention sweep (src/privacy/retention.ts) deletes through the
 * `RetentionRepository` seam; this is the pool-backed implementation of that
 * seam. It pushes the expiry predicate down into a single parameterized DELETE
 * so the sweep removes exactly the rows for which
 * `isExpired(row.timestamp, now, retentionDays)` holds — the SQL `<` mirrors
 * that predicate's strict `now - ts > retentionDays` (Req 9.5, Property 21).
 *
 * Kept here in the db module (rather than in privacy) because it depends on the
 * pool; task 3.2's note allows implementing it against the pool now. Task 3.3
 * builds the rest of the parameterized DAL alongside it.
 */
import type { RetentionRepository } from '../privacy/retention.js';

/** Minimal parameterized-query surface needed for the delete. `pg.Pool` satisfies it. */
export interface ParameterizedPool {
  query(
    sql: string,
    params: readonly unknown[],
  ): Promise<{ rowCount: number | null }>;
}

/**
 * Build a {@link RetentionRepository} that deletes expired rows via the pool.
 *
 * `deleteExpired(now, retentionDays)` runs:
 *
 * ```sql
 * DELETE FROM test_results
 * WHERE timestamp < ($1::timestamptz - ($2 || ' days')::interval);
 * ```
 *
 * All statements are parameterized (no string interpolation) to prevent
 * injection. Returns the number of rows deleted.
 *
 * @param pool The parameterized query pool (a `pg.Pool` in production).
 */
export function createRetentionRepository(pool: ParameterizedPool): RetentionRepository {
  return {
    async deleteExpired(now: Date, retentionDays: number): Promise<number> {
      const result = await pool.query(
        `DELETE FROM test_results
         WHERE timestamp < ($1::timestamptz - ($2 || ' days')::interval)`,
        [now.toISOString(), String(retentionDays)],
      );
      return result.rowCount ?? 0;
    },
  };
}
