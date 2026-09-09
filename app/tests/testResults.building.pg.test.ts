/**
 * Property 11 — Results are retrievable by their building (Testcontainers).
 *
 * Task 3.5. Requirements: 2.8, 3.8, 4.1. Property 11.
 *
 * This is a persistence-oriented property test: it runs against a REAL
 * PostgreSQL instance (started via Testcontainers) so `queryByBuilding`
 * exercises actual SQL/`varchar`/NULL behavior rather than an in-memory
 * stand-in. The check is model-based: a generated dataset of results (with
 * various building values, including NULLs and repeated buildings) is inserted
 * through the real data access layer, and for a chosen building `b` the ids
 * returned by `queryByBuilding(b)` are compared, as a set, against the model's
 * set of ids whose stored building equals `b`.
 *
 * Docker requirement: Testcontainers needs a running Docker daemon. When Docker
 * is unavailable the whole suite is skipped gracefully (see `dockerAvailable`)
 * so the test never fails spuriously in environments without Docker.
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
import { Client } from 'pg';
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
    '[testResults.building.pg.test] Docker is not available; skipping Testcontainers-backed Property 11 test.',
  );
}

/**
 * NUMERIC column bounds from the migration DDL, chosen so generated inserts
 * never overflow:
 *  - dl_mbps / ul_mbps : NUMERIC(10,2) -> |value| < 100000000
 *  - ping_ms / jitter_ms: NUMERIC(8,2) -> |value| < 1000000
 * We keep well within these ranges. The building test cares about the string
 * `building` column, not the metric magnitudes, so tight bounds are fine.
 */
const metric = (max: number) =>
  fc.double({ min: 0, max, noNaN: true, noDefaultInfinity: true });

/**
 * A building value generator that intentionally produces:
 *  - a small pool of repeated building names (so many rows share a building),
 *  - occasional NULLs (unattributed location),
 *  - VARCHAR(100)-safe strings (<= 100 chars).
 * Using a small fixed pool guarantees repeats and non-empty query buckets.
 */
const buildingValue: fc.Arbitrary<string | null> = fc.oneof(
  fc.constant<string | null>(null),
  fc.constantFrom<string>(
    'Alkek Library',
    'Comal',
    'Derrick Hall',
    'Undergraduate Academic Center',
    'JCK',
    // A boundary-length (exactly 100 chars) name to exercise VARCHAR(100).
    'B'.repeat(100),
  ),
);

/** Build one insertable row with a given building and safe metric values. */
function makeRow(
  building: string | null,
  dl: number,
  ul: number,
  ping: number,
  jitter: number,
): InsertTestResult {
  return {
    dl_mbps: dl,
    ul_mbps: ul,
    ping_ms: ping,
    jitter_ms: jitter,
    idle_latency_ms: null,
    loaded_latency_dl_ms: null,
    loaded_latency_ul_ms: null,
    packet_loss_pct: null,
    ip: null,
    isp: null,
    ua: null,
    building,
    room: null,
    ticket_number: null,
    user_upn: null,
    user_display_name: null,
    ssid: null,
    network_info: null,
    os_info: null,
    client_log: null,
  };
}

describe.skipIf(!dockerAvailable)(
  'db: results are retrievable by building (Postgres)',
  () => {
    let container: StartedTestContainer;
    let client: Client;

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

      client = new Client({
        host: container.getHost(),
        port: container.getMappedPort(5432),
        user: 'test',
        password: 'test',
        database: 'testdb',
      });
      await client.connect();

      // Apply the real migration DDL so we exercise the actual schema/types.
      const ddl = readFileSync(MIGRATION_PATH, 'utf8');
      await client.query(ddl);
      await client.query(readFileSync(ADD_IP_MIGRATION_PATH, 'utf8'));
      await client.query(readFileSync(ADD_BUILDING_MIGRATION_PATH, 'utf8'));
    });

    afterAll(async () => {
      if (client) {
        await client.end();
      }
      if (container) {
        await container.stop();
      }
    });

    // Feature: txst-speedtest-portal, Property 11: Results are retrievable by their building
    it('Property 11: queryByBuilding(b) returns exactly the persisted results whose stored building equals b', async () => {
      const repo = createTestResultsRepository(client);

      await fc.assert(
        fc.asyncProperty(
          // A bounded dataset per run keeps each DB-backed iteration cheap while
          // still producing repeated buildings and NULLs across the set.
          fc.array(
            fc.record({
              building: buildingValue,
              dl: metric(100000),
              ul: metric(100000),
              ping: metric(60000),
              jitter: metric(60000),
            }),
            { minLength: 0, maxLength: 25 },
          ),
          // The building to query for: same pool as inserts, so the bucket is
          // frequently non-empty, but also exercises "no matching rows".
          fc.constantFrom<string>(
            'Alkek Library',
            'Comal',
            'Derrick Hall',
            'Undergraduate Academic Center',
            'JCK',
            'B'.repeat(100),
            'Nonexistent Building',
          ),
          async (rows, queryBuilding) => {
            // Fresh table each iteration so datasets do not bleed across runs.
            await client.query('TRUNCATE test_results RESTART IDENTITY');

            // Insert every generated row through the real DAL and record the
            // model: id -> stored building.
            const idToBuilding = new Map<number, string | null>();
            for (const r of rows) {
              const id = await repo.insertTestResult(
                makeRow(r.building, r.dl, r.ul, r.ping, r.jitter),
              );
              idToBuilding.set(id, r.building);
            }

            // Model: exactly the ids whose stored building equals the query
            // building. NULL buildings never match a concrete building value
            // (SQL `building = $1` is never true for NULL, matching this).
            const expectedIds = new Set<number>();
            for (const [id, b] of idToBuilding) {
              if (b === queryBuilding) {
                expectedIds.add(id);
              }
            }

            const returned = await repo.queryByBuilding(queryBuilding);
            const returnedIds = new Set<number>(returned.map((row) => row.id));

            // Every returned row actually has the queried building (correctness
            // of the returned payload, not just the id set).
            for (const row of returned) {
              expect(row.building).toBe(queryBuilding);
            }

            // Set equality: returned ids === model ids (no missing, no extra).
            expect(returnedIds.size).toBe(expectedIds.size);
            for (const id of expectedIds) {
              expect(returnedIds.has(id)).toBe(true);
            }
            for (const id of returnedIds) {
              expect(expectedIds.has(id)).toBe(true);
            }
          },
        ),
        // Reduced from the 100 default for a DB-backed property (each iteration
        // does real inserts + a real SELECT against a container), matching the
        // convention in retention.pg.test.ts while keeping broad coverage.
        { numRuns: 30 },
      );
    });
  },
);
