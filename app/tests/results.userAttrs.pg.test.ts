/**
 * Properties 9 & 10 — user-attribute persistence (Testcontainers). Task 9.3.
 * Requirements: 3.5, 5.5, 5.9, 9.6.
 *
 * These are persistence-oriented property tests: they exercise the real
 * parameterized data access layer (`createTestResultsRepository`, Task 3.3)
 * against a REAL PostgreSQL instance started via Testcontainers, so inserts and
 * round-trip reads exercise actual SQL/`VARCHAR` behavior (column length bounds,
 * NULL handling) rather than an in-memory stand-in.
 *
 * The DAL is the persistence layer the results route uses. Property 9 and 10
 * are about what the route persists into the identity columns from the session:
 *   - an authenticated session carries `(upn, displayName)` into
 *     `user_upn` / `user_display_name` (Req 3.5, 5.5);
 *   - an optional-mode unauthenticated test carries no identity, so both columns
 *     are NULL (Req 5.9, 9.6).
 * Inserting directly through the DAL with those exact values validates the
 * persistence layer; the route wiring that copies session attributes into the
 * insert is covered separately (Task 9.1).
 *
 *  - Property 9: for any (upn, displayName), a row inserted with those user
 *    attributes reads back with user_upn === upn and user_display_name ===
 *    displayName.
 *  - Property 10: a row inserted with user_upn=null and user_display_name=null
 *    reads back with both null.
 *
 * Column bounds are respected by the generators so inserts never overflow a
 * column (which would make Postgres reject the row for reasons unrelated to the
 * property): user_upn VARCHAR(320), user_display_name VARCHAR(200). The required
 * NOT NULL metric columns use NUMERIC scale-safe values (dl/ul NUMERIC(10,2),
 * ping/jitter NUMERIC(8,2)).
 *
 * Docker requirement: Testcontainers needs a running Docker daemon. When Docker
 * is unavailable the whole suite is skipped gracefully (see `dockerAvailable`),
 * mirroring the existing `retention.pg.test.ts` and
 * `testResults.persistence.pg.test.ts`.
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
    '[results.userAttrs.pg.test] Docker is not available; skipping Testcontainers-backed Properties 9 & 10.',
  );
}

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

/** Baseline required (NOT NULL) metric columns; scale-safe fixed values. */
const REQUIRED_METRICS = {
  dl_mbps: 100.0, // NUMERIC(10,2)
  ul_mbps: 50.0, // NUMERIC(10,2)
  ping_ms: 12.34, // NUMERIC(8,2)
  jitter_ms: 1.5, // NUMERIC(8,2)
} as const;

/**
 * A user_upn value: VARCHAR(320), NUL-free (Postgres text cannot store NUL).
 * The full 0..320 length range is exercised (including the empty string).
 */
const upnArb = fc
  .string({ maxLength: 320 })
  .filter((s) => !s.includes('\u0000'));

/**
 * A user_display_name value: VARCHAR(200), NUL-free. Full 0..200 length range.
 */
const displayNameArb = fc
  .string({ maxLength: 200 })
  .filter((s) => !s.includes('\u0000'));

// ---------------------------------------------------------------------------
// Testcontainers harness
// ---------------------------------------------------------------------------

// 120s hook/test timeouts are configured in vitest.config.ts for container spin-up.
describe.skipIf(!dockerAvailable)(
  'db: test_results user-attribute persistence (Postgres)',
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

    // Feature: txst-speedtest-portal, Property 9: Authenticated results carry the session's user attributes
    it('Property 9: a row inserted with session user attributes reads back with user_upn === upn and user_display_name === displayName', async () => {
      const repo = createTestResultsRepository(pool);

      await fc.assert(
        fc.asyncProperty(upnArb, displayNameArb, async (upn, displayName) => {
          // Fresh table each iteration so rows do not bleed across runs.
          await pool.query('TRUNCATE test_results RESTART IDENTITY');

          // The route copies the authenticated session's (upn, displayName)
          // into the identity columns; inserting directly with those values
          // validates that the persistence layer round-trips them.
          const row: InsertTestResult = {
            ...REQUIRED_METRICS,
            idle_latency_ms: null,
            loaded_latency_dl_ms: null,
            loaded_latency_ul_ms: null,
            packet_loss_pct: null,
            ip: null,
            isp: null,
            ua: null,
            building: null,
            room: null,
            ticket_number: null,
            user_upn: upn,
            user_display_name: displayName,
            ssid: null,
            network_info: null,
            os_info: null,
            client_log: null,
          };

          const id = await repo.insertTestResult(row);
          const read = await repo.getTestResultById(id);

          expect(read).not.toBeNull();
          if (!read) return;

          expect(read.user_upn).toBe(upn);
          expect(read.user_display_name).toBe(displayName);
        }),
        // Reduced from the 100 default for a DB-backed property (each iteration
        // does a real INSERT + SELECT against a container) while retaining
        // broad randomized coverage of the bounded identity domain.
        { numRuns: 30 },
      );
    });

    // Feature: txst-speedtest-portal, Property 10: Optional-mode unauthenticated results carry no identity
    it('Property 10: a row inserted with null user attributes reads back with user_upn and user_display_name both null', async () => {
      const repo = createTestResultsRepository(pool);

      await fc.assert(
        fc.asyncProperty(
          // The non-identity payload varies across runs so the no-identity
          // guarantee is shown to hold independently of the rest of the row.
          fc.record({
            building: fc.option(
              fc.string({ maxLength: 100 }).filter((s) => !s.includes('\u0000')),
              { nil: null },
            ),
            room: fc.option(
              fc.string({ maxLength: 100 }).filter((s) => !s.includes('\u0000')),
              { nil: null },
            ),
            ticket_number: fc.option(
              fc.string({ maxLength: 100 }).filter((s) => !s.includes('\u0000')),
              { nil: null },
            ),
          }),
          async (meta) => {
            await pool.query('TRUNCATE test_results RESTART IDENTITY');

            // An optional-mode unauthenticated test carries no session identity,
            // so the route inserts null for both identity columns.
            const row: InsertTestResult = {
              ...REQUIRED_METRICS,
              idle_latency_ms: null,
              loaded_latency_dl_ms: null,
              loaded_latency_ul_ms: null,
              packet_loss_pct: null,
              ip: null,
              isp: null,
              ua: null,
              building: meta.building,
              room: meta.room,
              ticket_number: meta.ticket_number,
              user_upn: null,
              user_display_name: null,
              ssid: null,
              network_info: null,
              os_info: null,
              client_log: null,
            };

            const id = await repo.insertTestResult(row);
            const read = await repo.getTestResultById(id);

            expect(read).not.toBeNull();
            if (!read) return;

            expect(read.user_upn).toBeNull();
            expect(read.user_display_name).toBeNull();
          },
        ),
        { numRuns: 30 },
      );
    });
  },
);
