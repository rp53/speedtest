/**
 * Parameterized data access layer for the `test_results` table (Task 3.3).
 *
 * Every statement is parameterized (no string interpolation of values) to
 * prevent SQL injection (Security Considerations, design.md). Optional/omitted
 * fields are mapped to SQL NULL rather than rejecting the row (Req 3.4).
 *
 * The layer is exposed as a repository factory that takes a query pool, so the
 * Testcontainers persistence property tests (3.4, 3.5, 9.3, 10.3, 16.2) can
 * inject a real `pg.Pool`, and unit tests can inject a fake.
 *
 * Exposed operations:
 *  - {@link TestResultsRepository.insertTestResult} — insert one row in a
 *    single transaction, returning the new id (Req 3.1, 3.2, 3.3, 3.4).
 *  - {@link TestResultsRepository.getTestResultById} — read a row back by id
 *    (used by round-trip property tests and agent intake).
 *  - {@link TestResultsRepository.updateAgentTelemetry} — set the agent-supplied
 *    ssid/network_info/os_info on an existing row (Req 6.4).
 *  - {@link TestResultsRepository.queryByBuilding} — return exactly the rows
 *    whose stored building equals the argument (Req 2.8, 3.8, 4.1).
 *  - {@link TestResultsRepository.trendByBuilding} — the trend aggregation query
 *    from design.md (group by building, count + 2-decimal ROUND averages,
 *    inclusive `[from, to]`, ordered by avg_dl_mbps ascending) (Req 4.2, 4.3,
 *    4.6).
 *
 * Requirements: 3.1, 3.2, 3.3, 3.4
 */
import type { TestResultRow, TrendRow } from '../types.js';

/**
 * A minimal parameterized-query surface compatible with `pg.Pool`. Tests can
 * inject a fake matching this shape; the real pool created by `createPool`
 * satisfies it (see also {@link ParameterizedPool} in retention-repository).
 *
 * `rows` carries the typed result set for SELECT/RETURNING statements;
 * `rowCount` is used by UPDATE to detect a missing target.
 */
export interface QueryablePool {
  query<R = unknown>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<{ rows: R[]; rowCount: number | null }>;
}

/**
 * The insertable shape: a full Test_Result minus the server-generated `id` and
 * `timestamp` (the DB assigns `id` via BIGSERIAL and defaults `timestamp` to
 * `now()`). This is exactly `TestResultRow` without `id`/`timestamp`, so the
 * persistence property tests can build a plain object from a generated
 * `TestResultRow`.
 *
 * All server-derived and identity fields (`ip`, `ua`, `user_upn`,
 * `user_display_name`) and agent fields (`ssid`, `network_info`, `os_info`) are
 * present but nullable — omit by passing `null`.
 */
export type InsertTestResult = Omit<TestResultRow, 'id' | 'timestamp'>;

/**
 * Columns written by `insertTestResult`, in a fixed order. `id` and `timestamp`
 * are intentionally excluded so the DB assigns them (BIGSERIAL / DEFAULT now()).
 * The order here drives both the column list and the `$n` placeholder order.
 */
const INSERT_COLUMNS = [
  'dl_mbps',
  'ul_mbps',
  'ping_ms',
  'jitter_ms',
  'idle_latency_ms',
  'loaded_latency_dl_ms',
  'loaded_latency_ul_ms',
  'packet_loss_pct',
  'ip',
  'isp',
  'ua',
  'building',
  'floor',
  'building_code',
  'building_description',
  'building_address1',
  'building_city',
  'building_state',
  'building_zip',
  'building_abbreviation',
  'room',
  'ticket_number',
  'user_upn',
  'user_display_name',
  'ssid',
  'network_info',
  'os_info',
  'public_ip',
  'private_ip',
  'server_observed_ip',
  'client_log',
] as const satisfies readonly (keyof InsertTestResult)[];

/**
 * Normalize an optional value to SQL NULL. `undefined` (field omitted) and
 * `null` both become `null`; any other value passes through unchanged. This is
 * what makes an omitted optional field persist as NULL rather than be rejected
 * (Req 3.4).
 */
function nullable<T>(value: T | null | undefined): T | null {
  return value === undefined || value === null ? null : value;
}

/** The data access layer over `test_results`. */
export interface TestResultsRepository {
  /**
   * Insert one Test_Result row in a single transaction and return the new id.
   *
   * Runs `BEGIN` / parameterized `INSERT ... RETURNING id` / `COMMIT` on a
   * single pooled connection so the write is atomic — on any error the
   * transaction is rolled back and no partial row remains (Req 3.6 support).
   * Omitted optional fields are stored as NULL (Req 3.4).
   */
  insertTestResult(row: InsertTestResult): Promise<number>;

  /**
   * Read a persisted row back by id, or `null` when no such row exists.
   * Used by the round-trip property tests and by agent intake to check
   * existence.
   */
  getTestResultById(id: number): Promise<TestResultRow | null>;

  /**
   * Set the agent-supplied telemetry (`ssid`, `network_info`, `os_info`) on an
   * existing row. Returns `true` when a row was updated, `false` when the id
   * does not exist (so the agent intake API can return 404 without a separate
   * existence probe) (Req 6.4, 6.5).
   */
  updateAgentTelemetry(
    id: number,
    telemetry: { ssid: string; network_info: string; os_info: string },
  ): Promise<boolean>;

  /**
   * Return exactly the rows whose stored `building` equals `building`
   * (Req 2.8, 3.8, 4.1). Ordered by id for deterministic results.
   */
  queryByBuilding(building: string): Promise<TestResultRow[]>;

  /**
   * The trend aggregation from design.md: group by building over the inclusive
   * range `[from, to]`, returning count and 2-decimal ROUND averages, ordered
   * by `avg_dl_mbps` ascending (lowest-performing buildings first)
   * (Req 4.2, 4.3, 4.6).
   */
  trendByBuilding(from: Date, to: Date): Promise<TrendRow[]>;
}

/** Column list used by SELECT so mapping is explicit and stable. */
const SELECT_COLUMNS = `id, timestamp, dl_mbps, ul_mbps, ping_ms, jitter_ms,
  idle_latency_ms, loaded_latency_dl_ms, loaded_latency_ul_ms, packet_loss_pct,
  ip, isp, ua, building, floor, building_code, building_description,
  building_address1, building_city, building_state, building_zip,
  building_abbreviation, room, ticket_number, user_upn, user_display_name,
  ssid, network_info, os_info, public_ip, private_ip, server_observed_ip,
  client_log`;

/**
 * The raw row shape returned by `pg` for `test_results`. NUMERIC columns come
 * back as strings from the driver (to preserve precision), so we coerce them to
 * numbers when mapping to {@link TestResultRow}.
 */
interface RawTestResultRow {
  id: string | number;
  timestamp: Date;
  dl_mbps: string | null;
  ul_mbps: string | null;
  ping_ms: string | null;
  jitter_ms: string | null;
  idle_latency_ms: string | null;
  loaded_latency_dl_ms: string | null;
  loaded_latency_ul_ms: string | null;
  packet_loss_pct: string | null;
  ip: string | null;
  isp: string | null;
  ua: string | null;
  building: string | null;
  floor: string | null;
  building_code: string | null;
  building_description: string | null;
  building_address1: string | null;
  building_city: string | null;
  building_state: string | null;
  building_zip: string | null;
  building_abbreviation: string | null;
  room: string | null;
  ticket_number: string | null;
  user_upn: string | null;
  user_display_name: string | null;
  ssid: string | null;
  network_info: string | null;
  os_info: string | null;
  public_ip: string | null;
  private_ip: string | null;
  server_observed_ip: string | null;
  client_log: string | null;
}

/** Coerce a nullable NUMERIC (string from `pg`) to a number, preserving null. */
function num(value: string | number | null): number | null {
  return value === null ? null : Number(value);
}

/** Coerce a required NUMERIC (never null in the DB) to a number. */
function reqNum(value: string | number | null): number {
  return Number(value);
}

/** Map a raw `pg` row to the typed {@link TestResultRow}, coercing NUMERICs. */
function mapRow(raw: RawTestResultRow): TestResultRow {
  return {
    id: Number(raw.id),
    timestamp: raw.timestamp,
    dl_mbps: reqNum(raw.dl_mbps),
    ul_mbps: reqNum(raw.ul_mbps),
    ping_ms: reqNum(raw.ping_ms),
    jitter_ms: reqNum(raw.jitter_ms),
    idle_latency_ms: num(raw.idle_latency_ms),
    loaded_latency_dl_ms: num(raw.loaded_latency_dl_ms),
    loaded_latency_ul_ms: num(raw.loaded_latency_ul_ms),
    packet_loss_pct: num(raw.packet_loss_pct),
    isp: raw.isp,
    building: raw.building,
    floor: num(raw.floor),
    building_code: raw.building_code,
    building_description: raw.building_description,
    building_address1: raw.building_address1,
    building_city: raw.building_city,
    building_state: raw.building_state,
    building_zip: raw.building_zip,
    building_abbreviation: raw.building_abbreviation,
    room: raw.room,
    ticket_number: raw.ticket_number,
    client_log: raw.client_log,
    ip: raw.ip,
    ua: raw.ua,
    user_upn: raw.user_upn,
    user_display_name: raw.user_display_name,
    ssid: raw.ssid,
    network_info: raw.network_info,
    os_info: raw.os_info,
    public_ip: raw.public_ip,
    private_ip: raw.private_ip,
    server_observed_ip: raw.server_observed_ip,
  };
}

/**
 * The trend aggregation SQL from design.md ("Trend / Reporting API"). Groups
 * non-null buildings within the inclusive time range, computes the count and
 * 2-decimal averages, and orders by average download ascending.
 *
 * Parameters: `$1` = from (inclusive), `$2` = to (inclusive).
 */
const TREND_SQL = `SELECT building,
       COUNT(*)                          AS count,
       ROUND(AVG(dl_mbps)::numeric, 2)   AS avg_dl_mbps,
       ROUND(AVG(ul_mbps)::numeric, 2)   AS avg_ul_mbps,
       ROUND(AVG(ping_ms)::numeric, 2)   AS avg_ping_ms,
       ROUND(AVG(jitter_ms)::numeric, 2) AS avg_jitter_ms
FROM test_results
WHERE building IS NOT NULL
  AND timestamp >= $1 AND timestamp <= $2
GROUP BY building
ORDER BY avg_dl_mbps ASC`;

/** Raw aggregate row from the trend query (NUMERIC/COUNT come back as strings). */
interface RawTrendRow {
  building: string;
  count: string | number;
  avg_dl_mbps: string | null;
  avg_ul_mbps: string | null;
  avg_ping_ms: string | null;
  avg_jitter_ms: string | null;
}

/**
 * Build a {@link TestResultsRepository} backed by a parameterized query pool.
 *
 * @param pool A parameterized-query pool (a `pg.Pool` in production; a fake in
 *             unit tests).
 */
export function createTestResultsRepository(
  pool: QueryablePool,
): TestResultsRepository {
  const insertSql = buildInsertSql();

  return {
    async insertTestResult(row: InsertTestResult): Promise<number> {
      // Map every insertable column, coercing omitted optionals to NULL.
      const params = INSERT_COLUMNS.map((col) =>
        nullable((row as Record<string, unknown>)[col]),
      );

      // Single transaction on one pooled connection: BEGIN / INSERT / COMMIT,
      // rolling back on any failure so no partial write remains (Req 3.6).
      await pool.query('BEGIN');
      try {
        const result = await pool.query<{ id: string | number }>(
          insertSql,
          params,
        );
        const inserted = result.rows[0];
        if (!inserted) {
          throw new Error('INSERT ... RETURNING id produced no row');
        }
        await pool.query('COMMIT');
        return Number(inserted.id);
      } catch (error) {
        // Best-effort rollback; surface the original error to the caller.
        try {
          await pool.query('ROLLBACK');
        } catch {
          // Ignore rollback failure; the original error is what matters.
        }
        throw error;
      }
    },

    async getTestResultById(id: number): Promise<TestResultRow | null> {
      const result = await pool.query<RawTestResultRow>(
        `SELECT ${SELECT_COLUMNS} FROM test_results WHERE id = $1`,
        [id],
      );
      const raw = result.rows[0];
      return raw ? mapRow(raw) : null;
    },

    async updateAgentTelemetry(
      id: number,
      telemetry: { ssid: string; network_info: string; os_info: string },
    ): Promise<boolean> {
      const result = await pool.query(
        `UPDATE test_results
            SET ssid = $2, network_info = $3, os_info = $4
          WHERE id = $1`,
        [id, telemetry.ssid, telemetry.network_info, telemetry.os_info],
      );
      return (result.rowCount ?? 0) > 0;
    },

    async queryByBuilding(building: string): Promise<TestResultRow[]> {
      const result = await pool.query<RawTestResultRow>(
        `SELECT ${SELECT_COLUMNS} FROM test_results WHERE building = $1 ORDER BY id`,
        [building],
      );
      return result.rows.map(mapRow);
    },

    async trendByBuilding(from: Date, to: Date): Promise<TrendRow[]> {
      const result = await pool.query<RawTrendRow>(TREND_SQL, [
        from.toISOString(),
        to.toISOString(),
      ]);
      return result.rows.map((raw) => ({
        building: raw.building,
        count: Number(raw.count),
        avg_dl_mbps: Number(raw.avg_dl_mbps),
        avg_ul_mbps: Number(raw.avg_ul_mbps),
        avg_ping_ms: Number(raw.avg_ping_ms),
        avg_jitter_ms: Number(raw.avg_jitter_ms),
      }));
    },
  };
}

/**
 * Build the parameterized INSERT statement from {@link INSERT_COLUMNS}. The
 * column list and the `$1..$n` placeholders are generated from the same source
 * of truth so they stay in lockstep. `RETURNING id` yields the new BIGSERIAL id.
 */
function buildInsertSql(): string {
  const columns = INSERT_COLUMNS.join(', ');
  const placeholders = INSERT_COLUMNS.map((_, i) => `$${i + 1}`).join(', ');
  return `INSERT INTO test_results (${columns}) VALUES (${placeholders}) RETURNING id`;
}
