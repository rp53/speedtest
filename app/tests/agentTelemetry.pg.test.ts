/**
 * Properties 22 & 23 — agent telemetry intake (Testcontainers). Task 16.2.
 * Requirements: 6.4, 6.5, 6.6.
 *
 * These are persistence-oriented property tests: they exercise the real
 * parameterized data access layer (`createTestResultsRepository`, Task 3.3) —
 * specifically `updateAgentTelemetry` (Task 16.1's persistence layer) — against
 * a REAL PostgreSQL instance started via Testcontainers, so the UPDATE, the
 * missing-row detection (via `rowCount`), and the round-trip read all exercise
 * actual SQL/`VARCHAR(255)`/`TEXT` behavior rather than an in-memory stand-in.
 *
 * `updateAgentTelemetry(id, {ssid, network_info, os_info})` returns `true` when
 * a row was updated and `false` when the id does not exist, which is exactly the
 * behavior the agent intake API (Task 16.1) uses to return 200 vs 404.
 *
 *  - Property 22 (round-trip): insert a base row, then update its agent
 *    telemetry with generated values (INCLUDING empty strings). Afterwards the
 *    row's `ssid`/`network_info`/`os_info` equal the submitted values and NO
 *    other column changed — verified by comparing the full row before and after
 *    and asserting only the three agent fields differ.
 *
 *  - Property 23 (missing id rejected): for an id NOT present in the store,
 *    `updateAgentTelemetry` returns `false` (not-found) and makes no change to
 *    any stored result — verified by snapshotting every row before the call and
 *    asserting the full store is byte-for-byte identical afterwards.
 *
 * Column bounds are respected by the generators so the UPDATE never overflows a
 * column (which would reject the row for reasons unrelated to the property):
 * ssid VARCHAR(255); network_info/os_info TEXT. All generated strings are
 * NUL-free (Postgres text cannot store NUL). The base row's required NOT NULL
 * metric columns use NUMERIC scale-safe values (dl/ul NUMERIC(10,2),
 * ping/jitter NUMERIC(8,2)).
 *
 * Docker requirement: Testcontainers needs a running Docker daemon. When Docker
 * is unavailable the whole suite is skipped gracefully (see `dockerAvailable`),
 * mirroring the existing `retention.pg.test.ts`,
 * `testResults.persistence.pg.test.ts`, and `results.userAttrs.pg.test.ts`.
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
import type { TestResultRow } from '../src/types.js';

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
    '[agentTelemetry.pg.test] Docker is not available; skipping Testcontainers-backed Properties 22 & 23.',
  );
}

// ---------------------------------------------------------------------------
// Generators (respect column bounds; all NUL-free)
// ---------------------------------------------------------------------------

/** Baseline required (NOT NULL) metric columns; scale-safe fixed values. */
const REQUIRED_METRICS = {
  dl_mbps: 100.0, // NUMERIC(10,2)
  ul_mbps: 50.0, // NUMERIC(10,2)
  ping_ms: 12.34, // NUMERIC(8,2)
  jitter_ms: 1.5, // NUMERIC(8,2)
} as const;

/** NUL-free string cap; used for VARCHAR/TEXT generators. */
const nulFree = (s: string) => !s.includes('\u0000');

/** ssid: VARCHAR(255), NUL-free. Range 0..255 INCLUDES the empty string. */
const ssidArb = fc.string({ maxLength: 255 }).filter(nulFree);

/** network_info / os_info: TEXT, NUL-free, bounded. Range INCLUDES empty. */
const textArb = fc.string({ maxLength: 300 }).filter(nulFree);

/** An arbitrary base row for the target result whose telemetry we later set. */
const baseRowArb: fc.Arbitrary<InsertTestResult> = fc.record({
  building: fc.option(fc.string({ maxLength: 100 }).filter(nulFree), {
    nil: null,
  }),
  room: fc.option(fc.string({ maxLength: 100 }).filter(nulFree), { nil: null }),
  ticket_number: fc.option(fc.string({ maxLength: 100 }).filter(nulFree), {
    nil: null,
  }),
  isp: fc.option(textArb, { nil: null }),
  ip: fc.option(textArb, { nil: null }),
  ua: fc.option(textArb, { nil: null }),
  user_upn: fc.option(fc.string({ maxLength: 320 }).filter(nulFree), {
    nil: null,
  }),
  user_display_name: fc.option(fc.string({ maxLength: 200 }).filter(nulFree), {
    nil: null,
  }),
  client_log: fc.option(textArb, { nil: null }),
}).map((meta) => ({
  ...REQUIRED_METRICS,
  idle_latency_ms: null,
  loaded_latency_dl_ms: null,
  loaded_latency_ul_ms: null,
  packet_loss_pct: null,
  ...meta,
  // Agent fields start unset (null); the update is what sets them.
  ssid: null,
  network_info: null,
  os_info: null,
}));

/** The generated agent payload; each field independently includes "". */
const telemetryArb = fc.record({
  ssid: ssidArb,
  network_info: textArb,
  os_info: textArb,
});

// The three columns the agent intake is allowed to touch.
const AGENT_FIELDS = ['ssid', 'network_info', 'os_info'] as const;
// Every column of a read row, so "no other field changed" is exhaustive.
const ALL_FIELDS = [
  'id',
  'timestamp',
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
  'room',
  'ticket_number',
  'user_upn',
  'user_display_name',
  'ssid',
  'network_info',
  'os_info',
  'client_log',
] as const satisfies readonly (keyof TestResultRow)[];

/** Stable, comparable snapshot of a row (Date -> epoch millis). */
function snapshot(row: TestResultRow): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of ALL_FIELDS) {
    const value = (row as Record<string, unknown>)[field];
    out[field] = value instanceof Date ? value.getTime() : value;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Testcontainers harness
// ---------------------------------------------------------------------------

// 120s hook/test timeouts are configured in vitest.config.ts for container spin-up.
describe.skipIf(!dockerAvailable)(
  'db: agent telemetry intake (Postgres)',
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

    // Feature: txst-speedtest-portal, Property 22: Agent telemetry update round-trip
    it('Property 22: after intake, ssid/network_info/os_info equal the submitted values and no other field changes', async () => {
      const repo = createTestResultsRepository(pool);

      await fc.assert(
        fc.asyncProperty(
          baseRowArb,
          telemetryArb,
          async (baseRow, telemetry) => {
            // Fresh table each iteration so rows do not bleed across runs.
            await pool.query('TRUNCATE test_results RESTART IDENTITY');

            // Insert the base row and capture the full row BEFORE the update.
            const id = await repo.insertTestResult(baseRow);
            const before = await repo.getTestResultById(id);
            expect(before).not.toBeNull();
            if (!before) return;

            // Agent intake sets the three telemetry fields (empty strings are
            // valid and stored as-is, Req 6.6).
            const updated = await repo.updateAgentTelemetry(id, telemetry);
            expect(updated).toBe(true);

            const after = await repo.getTestResultById(id);
            expect(after).not.toBeNull();
            if (!after) return;

            // The three agent fields equal the submitted values exactly
            // (including empty strings).
            expect(after.ssid).toBe(telemetry.ssid);
            expect(after.network_info).toBe(telemetry.network_info);
            expect(after.os_info).toBe(telemetry.os_info);

            // No OTHER field changed: every non-agent column is identical to
            // its pre-update value.
            const beforeSnap = snapshot(before);
            const afterSnap = snapshot(after);
            const agentSet = new Set<string>(AGENT_FIELDS);
            for (const field of ALL_FIELDS) {
              if (agentSet.has(field)) continue;
              expect(afterSnap[field]).toStrictEqual(beforeSnap[field]);
            }
          },
        ),
        // Reduced from the 100 default for a DB-backed property (each iteration
        // does a real INSERT + UPDATE + SELECT against a container) while
        // retaining broad randomized coverage of the bounded input space.
        { numRuns: 30 },
      );
    });

    // Feature: txst-speedtest-portal, Property 23: Agent telemetry for a missing result is rejected
    it('Property 23: updating a missing id returns false and leaves every stored result unchanged', async () => {
      const repo = createTestResultsRepository(pool);

      await fc.assert(
        fc.asyncProperty(
          // Seed some existing rows so "no change to any stored result" is a
          // meaningful assertion over a non-empty store.
          fc.array(baseRowArb, { minLength: 1, maxLength: 4 }),
          telemetryArb,
          async (seedRows, telemetry) => {
            await pool.query('TRUNCATE test_results RESTART IDENTITY');

            // Insert the seed rows and remember their ids.
            const ids: number[] = [];
            for (const row of seedRows) {
              ids.push(await repo.insertTestResult(row));
            }

            // Choose an id that is guaranteed NOT present: max existing id + 1
            // (ids are BIGSERIAL starting at 1, so this is always absent).
            const missingId = Math.max(...ids) + 1;

            // Snapshot the entire store before the call.
            const before = await Promise.all(
              ids.map((id) => repo.getTestResultById(id)),
            );
            const beforeSnaps = before.map((r) => {
              expect(r).not.toBeNull();
              return snapshot(r as TestResultRow);
            });

            // Update against the missing id: must report not-found (false).
            const updated = await repo.updateAgentTelemetry(
              missingId,
              telemetry,
            );
            expect(updated).toBe(false);

            // The confirming absence: reading the missing id yields null.
            expect(await repo.getTestResultById(missingId)).toBeNull();

            // Every stored result is byte-for-byte identical afterwards.
            const after = await Promise.all(
              ids.map((id) => repo.getTestResultById(id)),
            );
            after.forEach((r, i) => {
              expect(r).not.toBeNull();
              expect(snapshot(r as TestResultRow)).toStrictEqual(
                beforeSnaps[i],
              );
            });
          },
        ),
        { numRuns: 30 },
      );
    });
  },
);
