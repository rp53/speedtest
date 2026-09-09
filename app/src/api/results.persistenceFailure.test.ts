/**
 * Task 9.4 — dedicated integration tests for persistence failure and TLS on
 * `POST /api/results`.
 *
 * These exercise the end-to-end request path via `app.inject` with an injected
 * {@link TestResultsRepository} whose `insertTestResult` rejects, so the two
 * failure behaviours the results route promises are asserted at the HTTP
 * boundary without a real database:
 *
 *  - Req 3.6 — a generic persistence failure makes NO partial write, returns
 *    `503 { error: 'result_not_stored' }` with no `id`, and logs the error. The
 *    DAL runs the insert inside a single BEGIN/INSERT/COMMIT transaction and
 *    rolls back on any error, so a single attempted write leaves no partial
 *    row; we assert the write was attempted exactly once as the observable
 *    proxy for "no partial write" at this seam.
 *  - Req 9.4 — when the encrypted connection to the Results_Database cannot be
 *    established (a TLS handshake / connection-establishment failure that
 *    {@link isTransmissionFailure} classifies true, e.g. `ECONNREFUSED` or a
 *    "server does not support SSL connections" message), the transmission is
 *    aborted (never downgraded to plaintext), the result is retained unsent
 *    (no `id` returned), and a distinct transmission-failed error is logged.
 *
 * These complement the existing coverage in `results-route.test.ts`; the
 * describe/it names here are intentionally distinct so nothing collides.
 *
 * Requirements: 3.6, 9.4
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import type {
  InsertTestResult,
  TestResultsRepository,
} from '../db/testResults.js';
import { createBuildingCatalog, type BuildingCatalog } from '../buildings/catalog.js';

/** A small fixed catalog so a valid submission can resolve its building. */
function testCatalog(): BuildingCatalog {
  return createBuildingCatalog([
    {
      code: '716',
      description: 'DERRICK HALL',
      address1: '105 PICKARD ST',
      city: 'SAN MARCOS',
      state: 'TX',
      zip: '78666',
      abbreviation: 'DERR',
    },
  ]);
}

/**
 * A repository whose `insertTestResult` always rejects with `error`, recording
 * how many times a write was attempted. Every attempt increments `insertCalls`
 * before rejecting, so a test can assert the route tried to persist exactly
 * once (and — because the real DAL wraps the insert in a transaction that rolls
 * back on error — that no partial row was committed).
 */
function rejectingRepository(
  error: unknown,
): TestResultsRepository & { insertCalls: number; last?: InsertTestResult } {
  const repo: TestResultsRepository & {
    insertCalls: number;
    last?: InsertTestResult;
  } = {
    insertCalls: 0,
    async insertTestResult(row: InsertTestResult): Promise<number> {
      repo.insertCalls += 1;
      repo.last = row;
      return Promise.reject(error);
    },
    async getTestResultById() {
      return null;
    },
    async updateAgentTelemetry() {
      return false;
    },
    async queryByBuilding() {
      return [];
    },
    async trendByBuilding() {
      return [];
    },
  };
  return repo;
}

/** A valid submission body — persistence is what fails, not validation. */
function validPayload(): Record<string, unknown> {
  return {
    dl_mbps: 312.75,
    ul_mbps: 88.5,
    ping_ms: 9.87,
    jitter_ms: 2.11,
    idle_latency_ms: 8,
    loaded_latency_dl_ms: 24,
    loaded_latency_ul_ms: 41,
    packet_loss_pct: 1.2,
    isp: 'TXST-NET',
    building: '716',
    floor: 2,
    room: '210',
    ticket_number: 'INC-1001',
    client_log: 'engine log',
  };
}

describe('Task 9.4: POST /api/results end-to-end persistence failure (Req 3.6)', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  it('generic DB failure aborts the write, returns 503 result_not_stored with no id, and logs the error', async () => {
    // A generic backend/query failure (SQLSTATE), NOT a TLS/connection signal.
    const dbError = Object.assign(new Error('could not serialize access'), {
      code: '40001',
    });
    const repo = rejectingRepository(dbError);
    app = await buildApp({ resultsRepository: repo, buildingCatalog: testCatalog() });
    const errorSpy = vi.spyOn(app.log, 'error');

    const res = await app.inject({
      method: 'POST',
      url: '/api/results',
      headers: { 'user-agent': 'IntegrationAgent/1.0' },
      payload: validPayload(),
    });

    // 503 with exactly the "not stored" envelope and no id (Req 3.6).
    expect(res.statusCode).toBe(503);
    const body = res.json();
    expect(body).toEqual({ error: 'result_not_stored' });
    expect(body.id).toBeUndefined();

    // The write was attempted once; the DAL transaction guarantees that a
    // failed attempt leaves no partial row.
    expect(repo.insertCalls).toBe(1);

    // The failure was recorded in the application log with a generic
    // (non-transmission) message, and the raw error travels under `err`.
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const [ctx, message] = errorSpy.mock.calls[0] as [
      Record<string, unknown>,
      string,
    ];
    expect(message).toContain('result_not_stored');
    expect(message).not.toContain('transmission_failed');
    expect(ctx.err).toBe(dbError);

    // The response body leaks no error internals.
    expect(JSON.stringify(body)).not.toContain('serialize');
  });
});

describe('Task 9.4: POST /api/results encrypted-transmission failure (Req 9.4)', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  it('connection-refused to RDS retains the result unsent, returns 503, and logs a transmission-failed error', async () => {
    // The encrypted connection to the Results_Database cannot be established.
    const connError = Object.assign(
      new Error('connect ECONNREFUSED 10.0.0.5:5432'),
      { code: 'ECONNREFUSED' },
    );
    const repo = rejectingRepository(connError);
    app = await buildApp({ resultsRepository: repo, buildingCatalog: testCatalog() });
    const errorSpy = vi.spyOn(app.log, 'error');

    const res = await app.inject({
      method: 'POST',
      url: '/api/results',
      headers: { 'user-agent': 'IntegrationAgent/1.0' },
      payload: validPayload(),
    });

    // 503 with no id -> the result is retained unsent from the client's view.
    expect(res.statusCode).toBe(503);
    const body = res.json();
    expect(body).toEqual({ error: 'result_not_stored' });
    expect(body.id).toBeUndefined();

    // The write was attempted once and aborted (never downgraded to plaintext).
    expect(repo.insertCalls).toBe(1);

    // A distinct transmission-failed error is logged (Req 9.4), not the generic
    // persistence message.
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const [ctx, message] = errorSpy.mock.calls[0] as [
      Record<string, unknown>,
      string,
    ];
    expect(message).toContain('transmission_failed');
    expect(message).toContain('retained unsent');
    expect(ctx.err).toBe(connError);
  });

  it('server refusing SSL (no error code, TLS message) is treated as a transmission failure', async () => {
    // pg reports a server that refuses TLS with this message and no socket code;
    // isTransmissionFailure classifies it via the message marker fallback.
    const sslError = new Error('The server does not support SSL connections');
    const repo = rejectingRepository(sslError);
    app = await buildApp({ resultsRepository: repo, buildingCatalog: testCatalog() });
    const errorSpy = vi.spyOn(app.log, 'error');

    const res = await app.inject({
      method: 'POST',
      url: '/api/results',
      payload: validPayload(),
    });

    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'result_not_stored' });
    expect(repo.insertCalls).toBe(1);

    expect(errorSpy).toHaveBeenCalledTimes(1);
    const [, message] = errorSpy.mock.calls[0] as [
      Record<string, unknown>,
      string,
    ];
    expect(message).toContain('transmission_failed');
  });
});
