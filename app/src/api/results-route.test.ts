import { describe, it, expect, afterEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import type {
  InsertTestResult,
  TestResultsRepository,
} from '../db/testResults.js';
import type { SessionStore, SessionRecord } from '../auth/session-store.js';
import { SESSION_COOKIE_NAME } from '../auth/callback-route.js';
import { validateSubmission, isTransmissionFailure } from './results-route.js';
import { createBuildingCatalog, type BuildingCatalog } from '../buildings/catalog.js';

/**
 * A small fixed building catalog for tests. Building `816` resolves to ALKEK
 * with full details so we can assert the denormalized columns; `507` is COMAL.
 */
function testCatalog(): BuildingCatalog {
  return createBuildingCatalog([
    {
      code: '816',
      description: 'ALBERT B. ALKEK LIBRARY',
      address1: '701 N GUADALUPE ST',
      city: 'SAN MARCOS',
      state: 'TX',
      zip: '78666',
      abbreviation: 'ALK',
    },
    {
      code: '507',
      description: 'COMAL',
      address1: '630 N LBJ ST',
      city: 'SAN MARCOS',
      state: 'TX',
      zip: '78666',
      abbreviation: 'CMAL',
    },
  ]);
}

/**
 * A fake repository that records the inserted row and returns a fixed id, so
 * tests can assert the exact insert shape without a database.
 */
function fakeRepo(id = 123): TestResultsRepository & { last?: InsertTestResult } {
  const repo: TestResultsRepository & { last?: InsertTestResult } = {
    async insertTestResult(row: InsertTestResult): Promise<number> {
      repo.last = row;
      return id;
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

/**
 * A fake repository whose `insertTestResult` always rejects with the supplied
 * error, so tests can exercise the persistence-failure / TLS paths (Task 9.2)
 * without a database. `insertCalls` counts invocations so a test can assert the
 * write was attempted (and, since the DAL rolls back, produced no partial row).
 */
function rejectingRepo(
  error: unknown,
): TestResultsRepository & { insertCalls: number } {
  const repo: TestResultsRepository & { insertCalls: number } = {
    insertCalls: 0,
    async insertTestResult(): Promise<number> {
      repo.insertCalls += 1;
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

/** A fake session store that returns a fixed session for a known cookie id. */
function fakeSessionStore(
  sid: string,
  session: SessionRecord | undefined,
): SessionStore {
  return {
    create: () => sid,
    get: (id: string) => (id === sid ? session : undefined),
    destroy: () => {},
  };
}

/** A valid submission body with all optional fields present. */
function validBody(): Record<string, unknown> {
  return {
    dl_mbps: 250.5,
    ul_mbps: 120.25,
    ping_ms: 12.34,
    jitter_ms: 1.23,
    idle_latency_ms: 10,
    loaded_latency_dl_ms: 20,
    loaded_latency_ul_ms: 30,
    packet_loss_pct: 0.5,
    isp: 'TXST-NET',
    // building is the catalog CODE (required); floor is a number (required);
    // room is optional free text.
    building: '507',
    floor: 1,
    room: '101',
    ticket_number: 'INC-42',
    client_log: 'client log line',
  };
}

describe('validateSubmission (server-side validation seam)', () => {
  const catalog = testCatalog();

  it('accepts a valid body, resolves the building, and normalizes metrics', () => {
    const res = validateSubmission(validBody(), undefined, catalog);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.dl_mbps).toBe(250.5);
      // building resolves to the full catalog record; floor is numeric.
      expect(res.value.building.code).toBe('507');
      expect(res.value.building.description).toBe('COMAL');
      expect(res.value.floor).toBe(1);
      expect(res.value.ticket_number).toBe('INC-42');
    }
  });

  it('rejects a missing building', () => {
    const body = { ...validBody() };
    delete body.building;
    const res = validateSubmission(body, undefined, catalog);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.error).toBe('invalid_building');
  });

  it('rejects a building code not in the catalog', () => {
    const body = { ...validBody(), building: '999999' };
    const res = validateSubmission(body, undefined, catalog);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.error).toBe('invalid_building');
  });

  it('rejects a missing floor', () => {
    const body = { ...validBody() };
    delete body.floor;
    const res = validateSubmission(body, undefined, catalog);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.error).toBe('invalid_floor');
  });

  it('rejects a non-numeric floor', () => {
    const body = { ...validBody(), floor: 'ground' };
    const res = validateSubmission(body, undefined, catalog);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.error).toBe('invalid_floor');
  });

  it('rejects a room longer than 100 characters', () => {
    const body = { ...validBody(), room: 'y'.repeat(101) };
    const res = validateSubmission(body, undefined, catalog);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.error).toBe('invalid_location');
  });

  it('accepts an omitted optional room', () => {
    const body = { ...validBody() };
    delete body.room;
    const res = validateSubmission(body, undefined, catalog);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value.room).toBeNull();
  });

  it('rejects a ticket that does not match the configured pattern', () => {
    const body = { ...validBody(), ticket_number: 'nope' };
    const res = validateSubmission(body, '^INC-\\d+$', catalog);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.error).toBe('invalid_ticket');
  });

  it('accepts any ticket when no pattern is configured', () => {
    const body = { ...validBody(), ticket_number: 'anything-goes' };
    const res = validateSubmission(body, undefined, catalog);
    expect(res.ok).toBe(true);
  });

  it('rejects a required metric out of range', () => {
    const body = { ...validBody(), dl_mbps: -1 };
    const res = validateSubmission(body, undefined, catalog);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.error).toBe('invalid_metric');
  });

  it('normalizes browser telemetry and caps ssid to 255 chars (VARCHAR(255))', () => {
    const body = {
      ...validBody(),
      ssid: 'S'.repeat(300),
      network_info: 'Wi-Fi',
      os_info: 'Windows 11',
    };
    const res = validateSubmission(body, undefined, catalog);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.ssid).toHaveLength(255);
      expect(res.value.network_info).toBe('Wi-Fi');
      expect(res.value.os_info).toBe('Windows 11');
    }
  });

  it('coerces missing browser telemetry to null', () => {
    const res = validateSubmission(validBody(), undefined, catalog);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.ssid).toBeNull();
      expect(res.value.network_info).toBeNull();
      expect(res.value.os_info).toBeNull();
    }
  });

  it('accepts null optional metrics (persist as null per Req 3.4)', () => {
    const body = {
      ...validBody(),
      idle_latency_ms: null,
      loaded_latency_dl_ms: null,
      loaded_latency_ul_ms: null,
      packet_loss_pct: null,
    };
    const res = validateSubmission(body, undefined, catalog);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.idle_latency_ms).toBeNull();
      expect(res.value.packet_loss_pct).toBeNull();
    }
  });
});

describe('validateSubmission — input hardening against forged bodies', () => {
  const catalog = testCatalog();

  it('caps over-long free-text fields (isp/client_log/network_info/os_info)', () => {
    const body = {
      ...validBody(),
      isp: 'I'.repeat(5000),
      client_log: 'L'.repeat(100000),
      network_info: 'N'.repeat(5000),
      os_info: 'O'.repeat(5000),
    };
    const res = validateSubmission(body, undefined, catalog);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.isp!.length).toBe(255);
      expect(res.value.client_log!.length).toBe(4096);
      expect(res.value.network_info!.length).toBe(512);
      expect(res.value.os_info!.length).toBe(512);
    }
  });

  it('caps an over-long ticket_number to 100 chars (no pattern configured)', () => {
    const body = { ...validBody(), ticket_number: 'T'.repeat(500) };
    const res = validateSubmission(body, undefined, catalog);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value.ticket_number!.length).toBe(100);
  });

  it('drops public_ip/private_ip that do not look like IP addresses', () => {
    const body = {
      ...validBody(),
      public_ip: '<script>alert(1)</script>',
      private_ip: 'not-an-ip ' + 'x'.repeat(500),
    };
    const res = validateSubmission(body, undefined, catalog);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.public_ip).toBeNull();
      expect(res.value.private_ip).toBeNull();
    }
  });

  it('keeps well-formed public_ip/private_ip (IPv4 and IPv6)', () => {
    const body = {
      ...validBody(),
      public_ip: '203.0.113.9',
      private_ip: '2001:db8::1',
    };
    const res = validateSubmission(body, undefined, catalog);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.public_ip).toBe('203.0.113.9');
      expect(res.value.private_ip).toBe('2001:db8::1');
    }
  });

  it('rejects non-number metric types smuggled as strings/objects', () => {
    for (const dl of ['250', { n: 1 }, true, null, NaN, Infinity, -1]) {
      const res = validateSubmission({ ...validBody(), dl_mbps: dl }, undefined, catalog);
      expect(res.ok, `dl_mbps=${String(dl)} should be rejected`).toBe(false);
    }
  });

  it('ignores unknown/extra body fields (mass-assignment resistance)', () => {
    const body = {
      ...validBody(),
      id: 999,
      timestamp: '1999-01-01',
      building_description: 'HACKED',
      building_code: '000',
      server_observed_ip: '9.9.9.9',
      user_upn: 'attacker@evil.com',
    };
    const res = validateSubmission(body, undefined, catalog);
    expect(res.ok).toBe(true);
    if (res.ok) {
      // building details come from the resolved catalog record, not the body.
      expect(res.value.building.description).toBe('COMAL');
      expect(res.value.building.code).toBe('507');
      // No identity/server fields are carried through the validated value.
      expect((res.value as Record<string, unknown>).user_upn).toBeUndefined();
      expect((res.value as Record<string, unknown>).server_observed_ip).toBeUndefined();
    }
  });
});

describe('POST /api/results (integration via app.inject)', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  it('valid submission -> 201 { id } with server-derived ip/ua and session user attrs', async () => {
    const repo = fakeRepo(777);
    const sid = 'session-abc';
    const session: SessionRecord = {
      user: { upn: 'jane@txstate.edu', displayName: 'Jane Doe' },
      tokens: { idToken: 'tok' },
      lastActivity: Date.now(),
      createdAt: Date.now(),
    };
    const sessionStore = fakeSessionStore(sid, session);
    app = await buildApp({
      resultsRepository: repo,
      sessionStore,
      buildingCatalog: testCatalog(),
    });

    const res = await app.inject({
      method: 'POST',
      url: '/api/results',
      headers: {
        'user-agent': 'TestAgent/9.9',
        cookie: `${SESSION_COOKIE_NAME}=${sid}`,
      },
      payload: validBody(),
    });

    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ id: 777 });

    const row = repo.last!;
    // ua taken server-side from the header, not the body.
    expect(row.ua).toBe('TestAgent/9.9');
    // ip taken server-side from the request (not present in the body).
    expect(typeof row.ip === 'string' || row.ip === null).toBe(true);
    // User attributes come from the session, never the body.
    expect(row.user_upn).toBe('jane@txstate.edu');
    expect(row.user_display_name).toBe('Jane Doe');
    // Submitted metric values are persisted; building resolves to its
    // Description (code 507 -> COMAL) with the floor stored numerically.
    expect(row.dl_mbps).toBe(250.5);
    expect(row.building).toBe('COMAL');
    expect(row.building_code).toBe('507');
    expect(row.floor).toBe(1);
    expect(row.ticket_number).toBe('INC-42');
    // Browser telemetry fields default to null when the body omits them.
    expect(row.ssid).toBeNull();
    expect(row.network_info).toBeNull();
    expect(row.os_info).toBeNull();
  });

  it('persists browser-captured telemetry (ssid/network_info/os_info) when the body includes them', async () => {
    const repo = fakeRepo(778);
    app = await buildApp({ resultsRepository: repo, buildingCatalog: testCatalog() });

    const res = await app.inject({
      method: 'POST',
      url: '/api/results',
      payload: {
        ...validBody(),
        ssid: 'TXST-WiFi',
        network_info: 'Wi-Fi 802.11ax',
        os_info: 'macOS 14.5',
      },
    });

    expect(res.statusCode).toBe(201);
    const row = repo.last!;
    // Browser telemetry round-trips onto the inserted row.
    expect(row.ssid).toBe('TXST-WiFi');
    expect(row.network_info).toBe('Wi-Fi 802.11ax');
    expect(row.os_info).toBe('macOS 14.5');
  });

  it('persists browser-supplied public_ip/private_ip and derives server_observed_ip from the request', async () => {
    const repo = fakeRepo(779);
    app = await buildApp({ resultsRepository: repo, buildingCatalog: testCatalog() });

    const res = await app.inject({
      method: 'POST',
      url: '/api/results',
      payload: {
        ...validBody(),
        public_ip: '203.0.113.5',
        private_ip: '10.0.0.42',
        // Attacker attempts to inject server_observed_ip via the body.
        server_observed_ip: '9.9.9.9',
      },
    });

    expect(res.statusCode).toBe(201);
    const row = repo.last!;
    // Browser-supplied capture fields round-trip onto the inserted row.
    expect(row.public_ip).toBe('203.0.113.5');
    expect(row.private_ip).toBe('10.0.0.42');
    // server_observed_ip is server-derived (request.ip), NOT the body value.
    expect(row.server_observed_ip).not.toBe('9.9.9.9');
    expect(typeof row.server_observed_ip === 'string' || row.server_observed_ip === null).toBe(
      true,
    );
    // The legacy `ip` column keeps the same server-derived value.
    expect(row.server_observed_ip).toBe(row.ip);
  });

  it('defaults public_ip/private_ip to null when the body omits them', async () => {
    const repo = fakeRepo();
    app = await buildApp({ resultsRepository: repo, buildingCatalog: testCatalog() });

    const res = await app.inject({
      method: 'POST',
      url: '/api/results',
      payload: validBody(),
    });

    expect(res.statusCode).toBe(201);
    const row = repo.last!;
    expect(row.public_ip).toBeNull();
    expect(row.private_ip).toBeNull();
    // server_observed_ip is still populated from the request.
    expect(row.server_observed_ip).toBe(row.ip);
  });

  it('ignores body-supplied user attributes (uses session, or null when none)', async () => {
    const repo = fakeRepo();
    // No session store injected -> unauthenticated optional-mode.
    app = await buildApp({ resultsRepository: repo, buildingCatalog: testCatalog() });

    const body = {
      ...validBody(),
      // Attacker attempts to inject identity + server fields via the body.
      user_upn: 'attacker@evil.com',
      user_display_name: 'Attacker',
      ip: '9.9.9.9',
      ua: 'SpoofedAgent/0',
    };
    const res = await app.inject({
      method: 'POST',
      url: '/api/results',
      headers: { 'user-agent': 'RealAgent/1.0' },
      payload: body,
    });

    expect(res.statusCode).toBe(201);
    const row = repo.last!;
    // Body-supplied identity is ignored: unauthenticated -> null (Req 9.6).
    expect(row.user_upn).toBeNull();
    expect(row.user_display_name).toBeNull();
    // ua is the real request header, not the spoofed body value.
    expect(row.ua).toBe('RealAgent/1.0');
    // ip is server-derived, not the spoofed body value.
    expect(row.ip).not.toBe('9.9.9.9');
  });

  it('unknown building code -> 400 invalid_building and nothing persisted', async () => {
    const repo = fakeRepo();
    const insertSpy = vi.spyOn(repo, 'insertTestResult');
    app = await buildApp({ resultsRepository: repo, buildingCatalog: testCatalog() });

    const res = await app.inject({
      method: 'POST',
      url: '/api/results',
      payload: { ...validBody(), building: '999999' },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('invalid_building');
    expect(insertSpy).not.toHaveBeenCalled();
  });

  it('invalid room length -> 400 invalid_location and nothing persisted', async () => {
    const repo = fakeRepo();
    const insertSpy = vi.spyOn(repo, 'insertTestResult');
    app = await buildApp({ resultsRepository: repo, buildingCatalog: testCatalog() });

    const res = await app.inject({
      method: 'POST',
      url: '/api/results',
      payload: { ...validBody(), room: 'z'.repeat(101) },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('invalid_location');
    expect(insertSpy).not.toHaveBeenCalled();
  });

  it('rejects an over-sized request body (413) and persists nothing', async () => {
    const repo = fakeRepo();
    const insertSpy = vi.spyOn(repo, 'insertTestResult');
    // Tiny body limit so the test payload exceeds it deterministically.
    app = await buildApp({
      resultsRepository: repo,
      buildingCatalog: testCatalog(),
      bodyLimit: 512,
    });

    const res = await app.inject({
      method: 'POST',
      url: '/api/results',
      payload: { ...validBody(), client_log: 'x'.repeat(10_000) },
    });

    // Fastify rejects the body before the handler runs.
    expect(res.statusCode).toBe(413);
    expect(insertSpy).not.toHaveBeenCalled();
  });

  it('does not trust building details from the body (uses the resolved catalog record)', async () => {
    const repo = fakeRepo();
    app = await buildApp({ resultsRepository: repo, buildingCatalog: testCatalog() });

    const res = await app.inject({
      method: 'POST',
      url: '/api/results',
      payload: {
        ...validBody(),
        building: '507',
        building_description: 'HACKED',
        building_city: 'EVILTOWN',
        building_code: '000',
      },
    });

    expect(res.statusCode).toBe(201);
    const row = repo.last!;
    // Persisted building details come from the catalog (code 507 = COMAL),
    // never from the attacker-supplied body fields.
    expect(row.building).toBe('COMAL');
    expect(row.building_code).toBe('507');
    expect(row.building_city).toBe('SAN MARCOS');
  });

  it('invalid ticket pattern -> 400 and nothing persisted', async () => {
    const repo = fakeRepo();
    const insertSpy = vi.spyOn(repo, 'insertTestResult');
    app = await buildApp({
      resultsRepository: repo,
      env: { TICKET_PATTERN: '^INC-\\d+$' },
      buildingCatalog: testCatalog(),
    });

    const res = await app.inject({
      method: 'POST',
      url: '/api/results',
      payload: { ...validBody(), ticket_number: 'BAD' },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('invalid_ticket');
    expect(insertSpy).not.toHaveBeenCalled();
  });

  it('applies IP redaction to ip/isp/client_log when REDACT_IP_ADDRESSES=true', async () => {
    const repo = fakeRepo();
    app = await buildApp({
      resultsRepository: repo,
      env: { REDACT_IP_ADDRESSES: 'true' },
      buildingCatalog: testCatalog(),
    });

    const res = await app.inject({
      method: 'POST',
      url: '/api/results',
      payload: {
        ...validBody(),
        isp: 'ISP for 203.0.113.7',
        client_log: 'connected from 203.0.113.7',
        public_ip: '203.0.113.7',
        private_ip: '192.168.1.50',
      },
    });

    expect(res.statusCode).toBe(201);
    const row = repo.last!;
    expect(row.isp).not.toContain('203.0.113.7');
    expect(row.client_log).not.toContain('203.0.113.7');
    // All IP fields are scrubbed of the raw addresses.
    expect(row.public_ip).not.toBe('203.0.113.7');
    expect(row.public_ip).not.toContain('203.0.113.7');
    expect(row.private_ip).not.toBe('192.168.1.50');
    expect(row.private_ip).not.toContain('192.168.1.50');
    // server_observed_ip is redacted too (whatever request.ip resolves to, the
    // stored value is the redacted form, matching the legacy `ip` column).
    expect(row.server_observed_ip).toBe(row.ip);
  });
});

describe('isTransmissionFailure (encrypted-transmission classifier, Req 9.4)', () => {
  it('classifies socket connection-establishment errors by code', () => {
    for (const code of [
      'ECONNREFUSED',
      'ENOTFOUND',
      'EHOSTUNREACH',
      'ETIMEDOUT',
      'ECONNRESET',
    ]) {
      expect(isTransmissionFailure(Object.assign(new Error('x'), { code }))).toBe(
        true,
      );
    }
  });

  it('classifies TLS handshake / certificate errors by code', () => {
    for (const code of [
      'DEPTH_ZERO_SELF_SIGNED_CERT',
      'SELF_SIGNED_CERT_IN_CHAIN',
      'ERR_TLS_CERT_ALTNAME_INVALID',
      'CERT_HAS_EXPIRED',
    ]) {
      expect(isTransmissionFailure(Object.assign(new Error('x'), { code }))).toBe(
        true,
      );
    }
  });

  it('classifies a "server does not support SSL" message with no code', () => {
    expect(
      isTransmissionFailure(
        new Error('The server does not support SSL connections'),
      ),
    ).toBe(true);
  });

  it('does not classify a generic DB error (e.g. a constraint violation)', () => {
    // A typical pg query error: has a SQLSTATE code, no TLS/socket signal.
    const dbError = Object.assign(new Error('duplicate key value'), {
      code: '23505',
    });
    expect(isTransmissionFailure(dbError)).toBe(false);
  });

  it('is safe for non-error inputs', () => {
    expect(isTransmissionFailure(undefined)).toBe(false);
    expect(isTransmissionFailure(null)).toBe(false);
    expect(isTransmissionFailure('boom')).toBe(false);
  });
});

describe('POST /api/results persistence failures (Task 9.2: Req 3.6, 9.4)', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  it('generic DB failure -> 503 result_not_stored, no id, error logged', async () => {
    const dbError = Object.assign(new Error('relation "test_results" is down'), {
      code: '57P01',
    });
    const repo = rejectingRepo(dbError);
    app = await buildApp({ resultsRepository: repo, buildingCatalog: testCatalog() });
    const errorSpy = vi.spyOn(app.log, 'error');

    const res = await app.inject({
      method: 'POST',
      url: '/api/results',
      payload: validBody(),
    });

    expect(res.statusCode).toBe(503);
    const body = res.json();
    expect(body).toEqual({ error: 'result_not_stored' });
    // No id is returned — nothing implies the result was stored.
    expect(body.id).toBeUndefined();
    // The write was attempted; the DAL transaction guarantees no partial row.
    expect(repo.insertCalls).toBe(1);
    // The failure was logged (Req 3.6).
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const [ctx, message] = errorSpy.mock.calls[0] as [
      Record<string, unknown>,
      string,
    ];
    expect(message).toContain('result_not_stored');
    // The response body must not leak error internals.
    expect(JSON.stringify(body)).not.toContain('test_results');
    // The logged context carries the raw error under `err`, not the response.
    expect(ctx.err).toBe(dbError);
  });

  it('TLS/connection failure -> 503, result retained unsent, transmission-failed logged', async () => {
    // Simulate the encrypted connection to RDS not being establishable.
    const tlsError = Object.assign(
      new Error('The server does not support SSL connections'),
      { code: 'ECONNREFUSED' },
    );
    const repo = rejectingRepo(tlsError);
    app = await buildApp({ resultsRepository: repo, buildingCatalog: testCatalog() });
    const errorSpy = vi.spyOn(app.log, 'error');

    const res = await app.inject({
      method: 'POST',
      url: '/api/results',
      payload: validBody(),
    });

    expect(res.statusCode).toBe(503);
    const body = res.json();
    expect(body).toEqual({ error: 'result_not_stored' });
    // No id -> the result is retained unsent from the client's perspective.
    expect(body.id).toBeUndefined();
    expect(repo.insertCalls).toBe(1);
    // A distinct transmission-failed error is logged (Req 9.4).
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const [, message] = errorSpy.mock.calls[0] as [
      Record<string, unknown>,
      string,
    ];
    expect(message).toContain('transmission_failed');
  });
});
