/**
 * Property 21 — Retention selects exactly the expired results (Testcontainers).
 *
 * Task 17.2. Requirements: 9.5. Property 21.
 *
 * This is a persistence-oriented property test: it runs the retention sweep
 * against a REAL PostgreSQL instance (started via Testcontainers) so the
 * expiry selection exercises actual SQL/`timestamptz`/`interval` behavior
 * rather than an in-memory stand-in. The check is model-based: the pure
 * predicate {@link isExpired} from `src/privacy/retention.ts` is the reference
 * implementation, and the surviving rows after a sweep are compared against
 * exactly the set the model says should NOT be deleted.
 *
 * Because task 3.3's concrete data access layer / repository does not exist yet
 * (`src/db/index.ts` is still a scaffold), this test:
 *   - inserts rows with a direct `pg` client, and
 *   - provides a small {@link RetentionRepository} implementation inline whose
 *     `deleteExpired` runs the SQL that mirrors `isExpired`:
 *         DELETE ... WHERE timestamp < ($1::timestamptz - ($2 || ' days')::interval)
 *     (the strict `<` is the SQL mirror of `now - ts > retentionDays`).
 * When the real repository lands, this same property can point at it unchanged.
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
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { Client } from 'pg';
import {
  isExpired,
  startRetentionSweep,
  type RetentionRepository,
} from '../src/privacy/retention.js';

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
 * without one; when it is missing we skip rather than fail. `docker info`
 * returns non-zero if the daemon is not running or the CLI is absent.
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
  // Surface why the suite is being skipped so a CI/log reader understands it
  // was intentional (Docker missing), not an accidental omission.
  // eslint-disable-next-line no-console
  console.warn(
    '[retention.pg.test] Docker is not available; skipping Testcontainers-backed Property 21 test.',
  );
}

/**
 * A retention repository backed by the live Postgres client. This stands in for
 * the not-yet-built DAL (Task 3.3). `deleteExpired` pushes the expiry predicate
 * into SQL, mirroring `isExpired`'s strict `now - ts > retentionDays`.
 */
function makePgRetentionRepository(client: Client): RetentionRepository {
  return {
    async deleteExpired(now: Date, retentionDays: number): Promise<number> {
      const res = await client.query(
        `DELETE FROM test_results
         WHERE timestamp < ($1::timestamptz - ($2::double precision * INTERVAL '1 day'))`,
        [now.toISOString(), retentionDays],
      );
      return res.rowCount ?? 0;
    },
  };
}

/** Insert one minimal result row at a specific timestamp; returns its id. */
async function insertResultAt(client: Client, ts: Date): Promise<number> {
  // Only the columns needed for the retention decision matter; the NOT NULL
  // metric columns get placeholder values. `timestamp` is set explicitly so we
  // control each row's age relative to `now`.
  const res = await client.query(
    `INSERT INTO test_results (timestamp, dl_mbps, ul_mbps, ping_ms, jitter_ms)
     VALUES ($1::timestamptz, 0, 0, 0, 0)
     RETURNING id`,
    [ts.toISOString()],
  );
  return res.rows[0].id as number;
}

// 120s hook/test timeouts are configured in vitest.config.ts for container spin-up.
describe.skipIf(!dockerAvailable)('privacy: retention sweep (Postgres)', () => {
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
        Wait.forLogMessage(/database system is ready to accept connections/, 2),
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
  });

  afterAll(async () => {
    if (client) {
      await client.end();
    }
    if (container) {
      await container.stop();
    }
  });

  // Feature: txst-speedtest-portal, Property 21: Retention selects exactly the expired results
  it('Property 21: the sweep deletes exactly the results for which now - ts > retentionDays', async () => {
    // `now` is fixed within a run; timestamps are generated relative to it as an
    // age in whole seconds, spanning from far past the window to future-dated,
    // so the boundary (age === retentionDays) and both sides are exercised.
    const now = new Date('2025-01-15T12:00:00.000Z');
    const DAY_SECONDS = 24 * 60 * 60;

    // A bounded dataset per run keeps each DB-backed iteration cheap; a reduced
    // (but still meaningful) run count keeps total wall time reasonable for a
    // container-backed property while retaining randomized coverage.
    await fc.assert(
      fc.asyncProperty(
        // retentionDays in [1, 30]; the SQL interval and the model agree on days.
        fc.integer({ min: 1, max: 30 }),
        // Each row: an age offset in seconds relative to `now`. Range spans
        // ~[-1 day, +40 days] worth of age so rows land clearly expired, clearly
        // retained, future-dated, and right at the day boundary.
        fc.array(
          fc.integer({ min: -DAY_SECONDS, max: 40 * DAY_SECONDS }),
          { minLength: 0, maxLength: 25 },
        ),
        async (retentionDays, ageSecondsList) => {
          // Fresh table each iteration so datasets do not bleed across runs.
          await client.query('TRUNCATE test_results RESTART IDENTITY');

          // Insert rows and track (id -> timestamp) so we can compute the model.
          const idToTs = new Map<number, Date>();
          for (const ageSeconds of ageSecondsList) {
            const ts = new Date(now.getTime() - ageSeconds * 1000);
            const id = await insertResultAt(client, ts);
            idToTs.set(id, ts);
          }

          // Model: the set of ids that should SURVIVE is exactly those NOT
          // expired per the pure predicate. Deleted = expired.
          const expectedSurvivors = new Set<number>();
          const expectedDeletedCount = { n: 0 };
          for (const [id, ts] of idToTs) {
            if (isExpired(ts, now, retentionDays)) {
              expectedDeletedCount.n += 1;
            } else {
              expectedSurvivors.add(id);
            }
          }

          // Run the sweep through the same scheduler wrapper the app uses, with
          // an injected fixed clock and a single immediate out-of-band pass.
          const repo = makePgRetentionRepository(client);
          const handle = startRetentionSweep(repo, retentionDays, {
            now: () => now,
          });
          const deletedCount = await handle.runOnce();
          handle.stop();

          // The sweep deletes exactly the selected (expired) rows and no others.
          expect(deletedCount).toBe(expectedDeletedCount.n);

          // The surviving rows equal exactly the model's non-expired set.
          const surviving = await client.query('SELECT id FROM test_results');
          const survivingIds = new Set<number>(
            surviving.rows.map((r) => r.id as number),
          );

          expect(survivingIds.size).toBe(expectedSurvivors.size);
          for (const id of expectedSurvivors) {
            expect(survivingIds.has(id)).toBe(true);
          }
          // And nothing extra survived.
          for (const id of survivingIds) {
            expect(expectedSurvivors.has(id)).toBe(true);
          }
        },
      ),
      // Reduced from the 100 default for a DB-backed property (each iteration
      // does real inserts + a real DELETE against a container), but kept at a
      // count that still gives broad randomized coverage of the boundary.
      { numRuns: 30 },
    );
  });
});
