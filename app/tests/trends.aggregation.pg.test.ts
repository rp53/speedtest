/**
 * Properties 12 & 13 — trend aggregation and ordering (Testcontainers).
 *
 * Task 10.3. Requirements: 4.2, 4.3, 4.6. Properties 12 & 13.
 *
 * These are persistence-oriented property tests: they run the real trend
 * aggregation query (`createTestResultsRepository(pool).trendByBuilding`,
 * Task 3.3) against a REAL PostgreSQL instance started via Testcontainers, so
 * the GROUP BY / COUNT / ROUND(AVG(...),2) / ORDER BY exercise actual
 * SQL/`NUMERIC`/`timestamptz` semantics (driver string<->number coercion,
 * column scale, Postgres ROUND rounding mode) rather than an in-memory
 * stand-in.
 *
 * Both checks are model-based: a generated dataset of results across several
 * buildings — with timestamps deliberately inside and outside the query range,
 * plus null-building rows — is inserted, then compared against a JS model that
 * mirrors the SQL:
 *
 *  - Property 12: for each building the returned `count` equals the number of
 *    that building's rows with timestamp in the inclusive `[from, to]`, and
 *    each `avg_*` equals the arithmetic mean of those rows' stored (2dp) metric
 *    rounded to 2 decimals. Rows outside the range and null-building rows are
 *    excluded.
 *  - Property 13: the returned sequence is sorted non-decreasing by
 *    `avg_dl_mbps`.
 *
 * ROUND-semantics handling
 * ------------------------
 * The DAL query is `ROUND(AVG(<col>)::numeric, 2)`. Postgres computes AVG over
 * the *stored* 2dp NUMERIC values at high precision, then ROUND on the `numeric`
 * type rounds half AWAY FROM ZERO. All generated metrics are non-negative, so
 * "half away from zero" coincides with "half up", which is what JS `Math.round`
 * does for non-negative inputs. The model therefore:
 *   1. reads back the stored (already 2dp) values,
 *   2. computes their exact arithmetic mean, then
 *   3. rounds to 2dp with a half-up rule that mirrors Postgres.
 * To avoid binary-float artifacts biting exactly at the .005 boundary, the
 * comparison uses `toBeCloseTo(expected, 2)` (tolerance < 0.005), which still
 * pins the value to the correct 2dp cent while tolerating sub-cent float noise.
 *
 * Timestamps: the DAL's `insertTestResult` defaults `timestamp` to `now()` and
 * does not accept an explicit timestamp, so rows are inserted with a direct
 * parameterized INSERT that sets `timestamp` (and building + the NOT NULL
 * metric columns) explicitly, giving per-row control over in-range vs
 * out-of-range placement.
 *
 * Docker requirement: Testcontainers needs a running Docker daemon. When Docker
 * is unavailable the whole suite is skipped gracefully (see `dockerAvailable`).
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fc from 'fast-check';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  GenericContainer,
  Wait,
  type StartedTestContainer,
} from 'testcontainers';
import { Pool } from 'pg';
import { createTestResultsRepository } from '../src/db/testResults.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATION_PATH = join(
  __dirname,
  '..',
  'src',
  'db',
  'migrations',
  '001_create_test_results.sql',
);

/**
 * Detect whether a usable Docker daemon is reachable. Testcontainers cannot run
 * without one; when it is missing we skip rather than fail.
 */
function isDockerAvailable(): boolean {
  try {
    execSync('docker info', { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const dockerAvailable = isDockerAvailable();

if (!dockerAvailable) {
  // eslint-disable-next-line no-console
  console.warn(
    '[trends.aggregation.pg.test] Docker is not available; skipping Testcontainers-backed Properties 12 & 13.',
  );
}

// ---------------------------------------------------------------------------
// The query range (fixed) and generator time window (spans both sides of it)
// ---------------------------------------------------------------------------

/** Inclusive query range `[FROM, TO]` used by every iteration. */
const FROM = new Date('2025-01-10T00:00:00.000Z');
const TO = new Date('2025-01-20T00:00:00.000Z');

/**
 * Row timestamps are generated as an offset in whole seconds from `FROM`,
 * spanning ~5 days before FROM to ~5 days after TO. This reliably lands rows
 * strictly before FROM, exactly on FROM, inside, exactly on TO, and after TO,
 * so the inclusive-boundary behaviour is exercised.
 */
const RANGE_SECONDS = Math.round((TO.getTime() - FROM.getTime()) / 1000); // 10 days
const FIVE_DAYS_SECONDS = 5 * 24 * 60 * 60;
const tsOffsetArb = fc.integer({
  min: -FIVE_DAYS_SECONDS,
  max: RANGE_SECONDS + FIVE_DAYS_SECONDS,
});

/** A small fixed pool of building labels so grouping produces multiple groups. */
const BUILDINGS = ['Alkek', 'Comal', 'Derrick', 'Evans'] as const;

/**
 * Round `value` to `dp` decimals via a scaled integer (avoids the float
 * artifacts a naive `toFixed` reparse can retain). Values are non-negative in
 * these tests, so `Math.round` (half up) matches the column's stored scale.
 */
function roundTo(value: number, dp: number): number {
  const factor = 10 ** dp;
  return Math.round(value * factor) / factor;
}

/**
 * A NUMERIC(_, scale) value in `[0, maxWhole]`, already rounded to `scale`
 * decimals so what we generate is exactly what Postgres stores (no scale
 * truncation surprises when we later model the average).
 */
function numericArb(maxWhole: number, scale: number): fc.Arbitrary<number> {
  const factor = 10 ** scale;
  return fc
    .integer({ min: 0, max: Math.round(maxWhole * factor) })
    .map((scaled) => scaled / factor);
}

// Metric domains match the migration column types but are kept modest so a
// handful of rows sum well within NUMERIC(10,2)/(8,2) bounds:
//   dl_mbps / ul_mbps : NUMERIC(10,2)  -> here 0..2000
//   ping_ms / jitter_ms : NUMERIC(8,2) -> here 0..2000
const dlUlArb = numericArb(2000, 2);
const latencyArb = numericArb(2000, 2);

/**
 * One generated row. `building` is one of the fixed labels or null (null rows
 * must be excluded from the trend entirely, per `WHERE building IS NOT NULL`).
 */
const rowArb = fc.record({
  building: fc.option(fc.constantFrom(...BUILDINGS), { nil: null }),
  offsetSeconds: tsOffsetArb,
  dl_mbps: dlUlArb,
  ul_mbps: dlUlArb,
  ping_ms: latencyArb,
  jitter_ms: latencyArb,
});

type GenRow = {
  building: string | null;
  offsetSeconds: number;
  dl_mbps: number;
  ul_mbps: number;
  ping_ms: number;
  jitter_ms: number;
};

/** True iff `ts` falls in the inclusive query range `[FROM, TO]`. */
function inRange(ts: Date): boolean {
  return ts.getTime() >= FROM.getTime() && ts.getTime() <= TO.getTime();
}

/**
 * Model of `ROUND(AVG(col)::numeric, 2)`, computed with EXACT integer
 * arithmetic to match Postgres's exact-decimal `numeric` semantics.
 *
 * Postgres stores each metric as an exact 2dp NUMERIC, computes AVG at high
 * precision, then ROUNDs to 2dp using round-half-AWAY-FROM-ZERO. A naive
 * float model (mean via `/` then `Math.round`) mis-rounds exactly at the
 * .005 boundary: e.g. mean of {0.00, 315.21} is exactly 157.605, which
 * Postgres rounds to 157.61, but `157.605 * 100` is `15760.4999…` in binary
 * float so `Math.round` yields 157.60 — a real 0.01 divergence, not float
 * noise.
 *
 * To mirror Postgres exactly: represent each value as an integer count of
 * cents (values are exactly 2dp, so this is lossless), sum them, and round
 * `sumCents / n` to the nearest cent using half-away-from-zero via pure
 * integer math. All generated values are non-negative, so half-away-from-zero
 * is half-up.
 */
function meanRounded2(values: number[]): number {
  const n = values.length;
  // Exact conversion to cents: value is generated at 2dp, so value*100 is an
  // integer up to float artifacts — Math.round pins it to that exact integer.
  const sumCents = values.reduce((acc, v) => acc + Math.round(v * 100), 0);
  const q = Math.floor(sumCents / n); // whole cents
  const r = sumCents - q * n; // remainder, 0 <= r < n
  // Round half away from zero: bump up when 2*r >= n (i.e. remainder >= n/2).
  const roundedCents = 2 * r >= n ? q + 1 : q;
  return roundedCents / 100;
}

// 120s hook/test timeouts are configured in vitest.config.ts for container spin-up.
describe.skipIf(!dockerAvailable)('db: trend aggregation (Postgres)', () => {
  let container: StartedTestContainer;
  let pool: Pool;

  beforeAll(async () => {
    container = await new GenericContainer('postgres:16-alpine')
      .withEnvironment({
        POSTGRES_USER: 'test',
        POSTGRES_PASSWORD: 'test',
        POSTGRES_DB: 'testdb',
      })
      .withExposedPorts(5432)
      .withWaitStrategy(
        Wait.forLogMessage(/database system is ready to accept connections/, 2),
      )
      .start();

    pool = new Pool({
      host: container.getHost(),
      port: container.getMappedPort(5432),
      user: 'test',
      password: 'test',
      database: 'testdb',
      max: 1,
    });

    const ddl = readFileSync(MIGRATION_PATH, 'utf8');
    await pool.query(ddl);
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
    if (container) {
      await container.stop();
    }
  });

  /**
   * Insert a generated row with an explicit timestamp. The DAL's
   * `insertTestResult` defaults `timestamp` to now() and takes no timestamp
   * argument, so we use a direct parameterized INSERT here (still parameterized
   * — no value interpolation) that sets timestamp + building + the NOT NULL
   * metric columns.
   */
  async function insertRow(row: GenRow): Promise<void> {
    const ts = new Date(FROM.getTime() + row.offsetSeconds * 1000);
    await pool.query(
      `INSERT INTO test_results
         (timestamp, building, dl_mbps, ul_mbps, ping_ms, jitter_ms)
       VALUES ($1::timestamptz, $2, $3, $4, $5, $6)`,
      [
        ts.toISOString(),
        row.building,
        row.dl_mbps,
        row.ul_mbps,
        row.ping_ms,
        row.jitter_ms,
      ],
    );
  }

  // Feature: txst-speedtest-portal, Property 12: Trend aggregates equal the mean of contained results
  it('Property 12: per building, count and each rounded average equal the model over rows in the inclusive range (null-building and out-of-range rows excluded)', async () => {
    const repo = createTestResultsRepository(pool);

    await fc.assert(
      fc.asyncProperty(
        // A bounded dataset (0..30 rows) keeps each DB-backed iteration cheap
        // while spanning several buildings, in/out-of-range timestamps, and
        // null-building rows.
        fc.array(rowArb, { minLength: 0, maxLength: 30 }),
        async (rows) => {
          await pool.query('TRUNCATE test_results RESTART IDENTITY');

          for (const row of rows) {
            await insertRow(row as GenRow);
          }

          // Model: group the in-range, non-null-building rows by building.
          const groups = new Map<string, GenRow[]>();
          for (const row of rows as GenRow[]) {
            if (row.building === null) continue;
            const ts = new Date(FROM.getTime() + row.offsetSeconds * 1000);
            if (!inRange(ts)) continue;
            const list = groups.get(row.building) ?? [];
            list.push(row);
            groups.set(row.building, list);
          }

          const actual = await repo.trendByBuilding(FROM, TO);

          // Same set of buildings: exactly those with >=1 in-range row.
          const actualBuildings = new Set(actual.map((r) => r.building));
          expect(actualBuildings.size).toBe(groups.size);
          for (const building of groups.keys()) {
            expect(actualBuildings.has(building)).toBe(true);
          }

          const byBuilding = new Map(actual.map((r) => [r.building, r]));
          for (const [building, list] of groups) {
            const trend = byBuilding.get(building);
            expect(trend).toBeDefined();
            if (!trend) continue;

            // count equals the number of in-range rows for this building.
            expect(trend.count).toBe(list.length);

            // Each average equals the mean of the stored 2dp values, rounded to
            // 2dp. `toBeCloseTo(_, 2)` pins to the correct cent while tolerating
            // sub-cent float noise (see ROUND-semantics note in the header).
            expect(trend.avg_dl_mbps).toBeCloseTo(
              meanRounded2(list.map((r) => r.dl_mbps)),
              2,
            );
            expect(trend.avg_ul_mbps).toBeCloseTo(
              meanRounded2(list.map((r) => r.ul_mbps)),
              2,
            );
            expect(trend.avg_ping_ms).toBeCloseTo(
              meanRounded2(list.map((r) => r.ping_ms)),
              2,
            );
            expect(trend.avg_jitter_ms).toBeCloseTo(
              meanRounded2(list.map((r) => r.jitter_ms)),
              2,
            );
          }
        },
      ),
      // Reduced from the 100 default for a DB-backed property (each iteration
      // does up to 30 real INSERTs + a real aggregate query against a
      // container) while retaining broad randomized coverage.
      { numRuns: 25 },
    );
  });

  // Feature: txst-speedtest-portal, Property 13: Trend output is ordered by ascending average download
  it('Property 13: the returned sequence is sorted non-decreasing by avg_dl_mbps', async () => {
    const repo = createTestResultsRepository(pool);

    await fc.assert(
      fc.asyncProperty(
        fc.array(rowArb, { minLength: 0, maxLength: 30 }),
        async (rows) => {
          await pool.query('TRUNCATE test_results RESTART IDENTITY');

          for (const row of rows) {
            await insertRow(row as GenRow);
          }

          const actual = await repo.trendByBuilding(FROM, TO);

          // The sequence of avg_dl_mbps must be non-decreasing.
          for (let i = 1; i < actual.length; i += 1) {
            expect(actual[i].avg_dl_mbps).toBeGreaterThanOrEqual(
              actual[i - 1].avg_dl_mbps,
            );
          }
        },
      ),
      { numRuns: 25 },
    );
  });
});
