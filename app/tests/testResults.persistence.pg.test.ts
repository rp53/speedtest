/**
 * Properties 7 & 8 — persistence round-trip and optional-field nullability
 * (Testcontainers). Task 3.4. Requirements: 2.3, 2.4, 3.2, 3.3, 2.5, 3.4, 6.8.
 *
 * These are persistence-oriented property tests: they exercise the real
 * parameterized data access layer (`createTestResultsRepository`, Task 3.3)
 * against a REAL PostgreSQL instance started via Testcontainers, so inserts and
 * round-trip reads exercise actual SQL/`NUMERIC`/`timestamptz` behavior (driver
 * string<->number coercion, column scale/precision) rather than an in-memory
 * stand-in.
 *
 * Both checks are model-based: the expected row is built directly from the
 * fast-check generator (the "model"), then compared against what the DAL reads
 * back after a real INSERT.
 *
 *  - Property 7: a valid generated result is inserted and read back; each metric
 *    equals the submitted value within NUMERIC rounding tolerance, and
 *    building/room/ticket_number equal the submitted strings.
 *  - Property 8: for an arbitrary omitted subset of the optional fields, the
 *    insert still succeeds and every omitted field reads back as null.
 *
 * NUMERIC column scale is respected by the generators so inserts never overflow
 * a column's scale (which would make Postgres reject the row for reasons
 * unrelated to the property): dl/ul `NUMERIC(10,2)`, ping/jitter/idle/loaded
 * `NUMERIC(8,2)`, packet loss `NUMERIC(4,1)`. Values are generated already
 * rounded to the column's scale so the round-trip is exact and the "within
 * rounding tolerance" comparison is unambiguous.
 *
 * Docker requirement: Testcontainers needs a running Docker daemon. When Docker
 * is unavailable the whole suite is skipped gracefully (see `dockerAvailable`),
 * mirroring the existing `retention.pg.test.ts`.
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
import {
  createTestResultsRepository,
  type InsertTestResult,
} from '../src/db/testResults.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATION_PATH = join(
  __dirname,
  '..',
  'src',
  'db',
  'migrations',
  '001_create_test_results.sql',
);
// Additive follow-up migration adding the public_ip/private_ip/server_observed_ip
// columns; applied after 001 so the DAL's full column set exists.
const ADD_IP_MIGRATION_PATH = join(
  __dirname,
  '..',
  'src',
  'db',
  'migrations',
  '002_add_ip_columns.sql',
);
// Additive migration adding floor + the denormalized building_* detail columns.
const ADD_BUILDING_MIGRATION_PATH = join(
  __dirname,
  '..',
  'src',
  'db',
  'migrations',
  '003_add_building_details_and_floor.sql',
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
    '[testResults.persistence.pg.test] Docker is not available; skipping Testcontainers-backed Properties 7 & 8.',
  );
}

// ---------------------------------------------------------------------------
// Generators (respect NUMERIC column scale so inserts never overflow scale)
// ---------------------------------------------------------------------------

/**
 * Round to `dp` decimal places the same way the column will store it, so the
 * generated value round-trips exactly. Using a scaled integer avoids binary
 * float artifacts (e.g. 0.1 + 0.2) that a naive `toFixed` reparse could keep.
 */
function roundTo(value: number, dp: number): number {
  const factor = 10 ** dp;
  return Math.round(value * factor) / factor;
}

/**
 * A NUMERIC(precision, scale) value in `[0, maxWhole]`, generated already
 * rounded to `scale` decimals. `maxWhole` is the domain max (kept safely under
 * the column's overflow bound so the insert is only ever rejected by a genuine
 * property violation, never by scale overflow).
 */
function numericArb(maxWhole: number, scale: number): fc.Arbitrary<number> {
  const factor = 10 ** scale;
  return fc
    .integer({ min: 0, max: Math.round(maxWhole * factor) })
    .map((scaled) => scaled / factor);
}

// Metric arbitraries matching the migration's column types/domains:
//   dl_mbps / ul_mbps : NUMERIC(10,2), domain max 100000
//   ping/jitter/idle/loaded : NUMERIC(8,2), domain max 60000
//   packet_loss_pct : NUMERIC(4,1), domain 0..100
const dlUlArb = numericArb(100000, 2);
const latencyArb = numericArb(60000, 2);
const lossArb = numericArb(100, 1);

/**
 * A short, DB-safe string for VARCHAR(100) fields (building/room/ticket). Kept
 * within 100 chars and avoids NUL which Postgres text cannot store.
 */
const shortStringArb = fc
  .string({ maxLength: 100 })
  .filter((s) => !s.includes('\u0000'));

/** Longer text for TEXT columns (isp/ua/etc.); still NUL-free and bounded. */
const textArb = fc
  .string({ maxLength: 200 })
  .filter((s) => !s.includes('\u0000'));

// ---------------------------------------------------------------------------
// Testcontainers harness
// ---------------------------------------------------------------------------

// 120s hook/test timeouts are configured in vitest.config.ts for container spin-up.
describe.skipIf(!dockerAvailable)(
  'db: test_results persistence round-trip (Postgres)',
  () => {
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
          Wait.forLogMessage(
            /database system is ready to accept connections/,
            2,
          ),
        )
        .start();

      pool = new Pool({
        host: container.getHost(),
        port: container.getMappedPort(5432),
        user: 'test',
        password: 'test',
        database: 'testdb',
        // Single connection so BEGIN/INSERT/COMMIT in insertTestResult run on
        // the same backend even though the DAL issues them as separate queries.
        max: 1,
      });

      // Apply the real migration DDL so we exercise the actual schema/types.
      const ddl = readFileSync(MIGRATION_PATH, 'utf8');
      await pool.query(ddl);
      await pool.query(readFileSync(ADD_IP_MIGRATION_PATH, 'utf8'));
      await pool.query(readFileSync(ADD_BUILDING_MIGRATION_PATH, 'utf8'));
    });

    afterAll(async () => {
      if (pool) {
        await pool.end();
      }
      if (container) {
        await container.stop();
      }
    });

    // Feature: txst-speedtest-portal, Property 7: Persistence round-trip preserves submitted values
    it('Property 7: reading a persisted row yields metrics within rounding tolerance and building/room/ticket equal to submitted strings', async () => {
      const repo = createTestResultsRepository(pool);

      await fc.assert(
        fc.asyncProperty(
          fc.record({
            dl_mbps: dlUlArb,
            ul_mbps: dlUlArb,
            ping_ms: latencyArb,
            jitter_ms: latencyArb,
            idle_latency_ms: latencyArb,
            loaded_latency_dl_ms: latencyArb,
            loaded_latency_ul_ms: latencyArb,
            packet_loss_pct: lossArb,
            isp: fc.option(textArb, { nil: null }),
            building: fc.option(shortStringArb, { nil: null }),
            room: fc.option(shortStringArb, { nil: null }),
            ticket_number: fc.option(shortStringArb, { nil: null }),
            client_log: fc.option(textArb, { nil: null }),
            ip: fc.option(textArb, { nil: null }),
            ua: fc.option(textArb, { nil: null }),
            user_upn: fc.option(fc.string({ maxLength: 320 }), { nil: null }),
            user_display_name: fc.option(fc.string({ maxLength: 200 }), {
              nil: null,
            }),
            ssid: fc.option(fc.string({ maxLength: 255 }), { nil: null }),
            network_info: fc.option(textArb, { nil: null }),
            os_info: fc.option(textArb, { nil: null }),
            public_ip: fc.option(textArb, { nil: null }),
            private_ip: fc.option(
              fc.string({ maxLength: 45 }).filter((s) => !s.includes('\u0000')),
              { nil: null },
            ),
            server_observed_ip: fc.option(textArb, { nil: null }),
          }),
          async (model) => {
            // Fresh table each iteration so datasets do not bleed across runs.
            await pool.query('TRUNCATE test_results RESTART IDENTITY');

            const row: InsertTestResult = model as InsertTestResult;

            const id = await repo.insertTestResult(row);
            const read = await repo.getTestResultById(id);

            expect(read).not.toBeNull();
            if (!read) return;

            // Metrics equal the submitted values within NUMERIC rounding
            // tolerance. Values were generated at the column's scale, so the
            // stored value should match the model rounded to that scale.
            expect(read.dl_mbps).toBeCloseTo(roundTo(model.dl_mbps, 2), 2);
            expect(read.ul_mbps).toBeCloseTo(roundTo(model.ul_mbps, 2), 2);
            expect(read.ping_ms).toBeCloseTo(roundTo(model.ping_ms, 2), 2);
            expect(read.jitter_ms).toBeCloseTo(roundTo(model.jitter_ms, 2), 2);
            expect(read.idle_latency_ms).toBeCloseTo(
              roundTo(model.idle_latency_ms as number, 2),
              2,
            );
            expect(read.loaded_latency_dl_ms).toBeCloseTo(
              roundTo(model.loaded_latency_dl_ms as number, 2),
              2,
            );
            expect(read.loaded_latency_ul_ms).toBeCloseTo(
              roundTo(model.loaded_latency_ul_ms as number, 2),
              2,
            );
            expect(read.packet_loss_pct).toBeCloseTo(
              roundTo(model.packet_loss_pct as number, 1),
              1,
            );

            // building/room/ticket_number equal the submitted strings exactly.
            expect(read.building).toBe(model.building);
            expect(read.room).toBe(model.room);
            expect(read.ticket_number).toBe(model.ticket_number);
          },
        ),
        // Reduced from the 100 default for a DB-backed property (each iteration
        // does a real INSERT + SELECT against a container) while retaining
        // broad randomized coverage.
        { numRuns: 30 },
      );
    });

    // Feature: txst-speedtest-portal, Property 8: Optional fields persist as null without rejection
    it('Property 8: any omitted subset of optional fields inserts successfully and reads back null for each omitted field', async () => {
      const repo = createTestResultsRepository(pool);

      // The optional fields that may be omitted. The required metric columns
      // (dl/ul/ping/jitter, all NOT NULL) are always supplied.
      const OPTIONAL_FIELDS = [
        'idle_latency_ms',
        'loaded_latency_dl_ms',
        'loaded_latency_ul_ms',
        'packet_loss_pct',
        'isp',
        'building',
        'room',
        'ticket_number',
        'client_log',
        'ip',
        'ua',
        'user_upn',
        'user_display_name',
        'ssid',
        'network_info',
        'os_info',
        'public_ip',
        'private_ip',
        'server_observed_ip',
      ] as const;

      await fc.assert(
        fc.asyncProperty(
          // Always-present required metrics.
          fc.record({
            dl_mbps: dlUlArb,
            ul_mbps: dlUlArb,
            ping_ms: latencyArb,
            jitter_ms: latencyArb,
          }),
          // An arbitrary subset of optional fields to OMIT (the complement is
          // supplied with a generated value). A record of per-field booleans is
          // a total, shrinkable way to pick any subset (including all/none).
          fc.record(
            Object.fromEntries(
              OPTIONAL_FIELDS.map((f) => [f, fc.boolean()]),
            ) as Record<(typeof OPTIONAL_FIELDS)[number], fc.Arbitrary<boolean>>,
          ),
          async (required, omitFlags) => {
            await pool.query('TRUNCATE test_results RESTART IDENTITY');

            // Build the insert: required metrics always present; each optional
            // field is either omitted (left off the object entirely, so the DAL
            // maps it to SQL NULL) or supplied with a valid generated value.
            const supplied: Record<string, unknown> = { ...required };

            // Value chosen per field so it fits the column type/scale.
            const valueFor: Record<string, unknown> = {
              idle_latency_ms: roundTo(1234.56, 2),
              loaded_latency_dl_ms: roundTo(2345.67, 2),
              loaded_latency_ul_ms: roundTo(3456.78, 2),
              packet_loss_pct: roundTo(12.3, 1),
              isp: 'Example ISP',
              building: 'Bldg-A',
              room: 'Room-101',
              ticket_number: 'TKT-1',
              client_log: 'log',
              ip: '203.0.113.9',
              ua: 'agent/1.0',
              user_upn: 'user@example.edu',
              user_display_name: 'Example User',
              ssid: 'wifi',
              network_info: 'eth0',
              os_info: 'os',
              public_ip: '203.0.113.5',
              private_ip: '10.0.0.42',
              server_observed_ip: '198.51.100.7',
            };

            const omitted = new Set<string>();
            for (const field of OPTIONAL_FIELDS) {
              if (omitFlags[field]) {
                omitted.add(field);
                // Intentionally not added to `supplied` -> DAL stores NULL.
              } else {
                supplied[field] = valueFor[field];
              }
            }

            // Insert must succeed regardless of which optionals are omitted.
            const id = await repo.insertTestResult(
              supplied as InsertTestResult,
            );
            const read = await repo.getTestResultById(id);

            expect(read).not.toBeNull();
            if (!read) return;

            // Each omitted optional field reads back as null; each supplied one
            // is non-null (confirming the omission, not the value, drove null).
            for (const field of OPTIONAL_FIELDS) {
              const value = (read as Record<string, unknown>)[field];
              if (omitted.has(field)) {
                expect(value).toBeNull();
              } else {
                expect(value).not.toBeNull();
              }
            }
          },
        ),
        { numRuns: 30 },
      );
    });
  },
);
