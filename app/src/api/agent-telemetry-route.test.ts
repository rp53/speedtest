import { describe, it, expect, afterEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import type { AgentTelemetryRepository } from './agent-telemetry-route.js';

/**
 * A fake agent-telemetry repository that records the (id, telemetry) it was
 * called with and returns a caller-controlled result, so the HTTP handler can
 * be exercised without a database. `existingIds` decides whether a given id is
 * treated as present (`true` -> updated) or missing (`false` -> not found).
 */
function fakeAgentRepo(
  existingIds: ReadonlySet<number>,
): AgentTelemetryRepository & {
  calls: Array<{ id: number; telemetry: { ssid: string; network_info: string; os_info: string } }>;
} {
  const repo: AgentTelemetryRepository & {
    calls: Array<{
      id: number;
      telemetry: { ssid: string; network_info: string; os_info: string };
    }>;
  } = {
    calls: [],
    async updateAgentTelemetry(id, telemetry): Promise<boolean> {
      repo.calls.push({ id, telemetry });
      return existingIds.has(id);
    },
  };
  return repo;
}

describe('POST /api/agent/telemetry (integration via app.inject)', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  it('existing id -> 200 and updateAgentTelemetry called with the exact fields', async () => {
    const repo = fakeAgentRepo(new Set([42]));
    app = await buildApp({ agentTelemetryRepository: repo });

    const res = await app.inject({
      method: 'POST',
      url: '/api/agent/telemetry',
      payload: {
        test_result_id: 42,
        ssid: 'TXST-WiFi',
        network_info: 'en0 10.0.0.5',
        os_info: 'macOS 15.1',
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ updated: true });
    expect(repo.calls).toHaveLength(1);
    expect(repo.calls[0].id).toBe(42);
    expect(repo.calls[0].telemetry).toEqual({
      ssid: 'TXST-WiFi',
      network_info: 'en0 10.0.0.5',
      os_info: 'macOS 15.1',
    });
  });

  it('empty-string fields are accepted and stored as provided (Req 6.6)', async () => {
    const repo = fakeAgentRepo(new Set([7]));
    app = await buildApp({ agentTelemetryRepository: repo });

    const res = await app.inject({
      method: 'POST',
      url: '/api/agent/telemetry',
      payload: {
        test_result_id: 7,
        ssid: '',
        network_info: '',
        os_info: 'Windows 11',
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ updated: true });
    expect(repo.calls[0].telemetry).toEqual({
      ssid: '',
      network_info: '',
      os_info: 'Windows 11',
    });
  });

  it('omitted string fields default to empty strings', async () => {
    const repo = fakeAgentRepo(new Set([9]));
    app = await buildApp({ agentTelemetryRepository: repo });

    const res = await app.inject({
      method: 'POST',
      url: '/api/agent/telemetry',
      payload: { test_result_id: 9 },
    });

    expect(res.statusCode).toBe(200);
    expect(repo.calls[0].telemetry).toEqual({
      ssid: '',
      network_info: '',
      os_info: '',
    });
  });

  it('numeric string id is accepted and coerced', async () => {
    const repo = fakeAgentRepo(new Set([123]));
    app = await buildApp({ agentTelemetryRepository: repo });

    const res = await app.inject({
      method: 'POST',
      url: '/api/agent/telemetry',
      payload: { test_result_id: '123', ssid: 'x', network_info: 'y', os_info: 'z' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ updated: true });
    expect(repo.calls[0].id).toBe(123);
  });

  it('missing id -> 404 test_result_not_found and no further change', async () => {
    // Repo reports the id as absent -> updateAgentTelemetry returns false.
    const repo = fakeAgentRepo(new Set());
    app = await buildApp({ agentTelemetryRepository: repo });

    const res = await app.inject({
      method: 'POST',
      url: '/api/agent/telemetry',
      payload: {
        test_result_id: 999,
        ssid: 'a',
        network_info: 'b',
        os_info: 'c',
      },
    });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'test_result_not_found' });
    // The DAL was consulted exactly once (its false result IS the not-found
    // signal); no other mutation is attempted.
    expect(repo.calls).toHaveLength(1);
    expect(repo.calls[0].id).toBe(999);
  });

  it('malformed body (no test_result_id) -> 400 and the DAL is never called', async () => {
    const repo = fakeAgentRepo(new Set([1]));
    app = await buildApp({ agentTelemetryRepository: repo });

    const res = await app.inject({
      method: 'POST',
      url: '/api/agent/telemetry',
      payload: { ssid: 'a', network_info: 'b', os_info: 'c' },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_body' });
    expect(repo.calls).toHaveLength(0);
  });

  it('malformed body (non-string telemetry field) -> 400 and no store change', async () => {
    const repo = fakeAgentRepo(new Set([1]));
    app = await buildApp({ agentTelemetryRepository: repo });

    const res = await app.inject({
      method: 'POST',
      url: '/api/agent/telemetry',
      payload: { test_result_id: 1, ssid: 123, network_info: 'b', os_info: 'c' },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_body' });
    expect(repo.calls).toHaveLength(0);
  });

  it('rejects a zero/negative/non-integer id -> 400 and no store change', async () => {
    const repo = fakeAgentRepo(new Set([1]));
    app = await buildApp({ agentTelemetryRepository: repo });

    for (const id of [0, -5, 1.5, '0', 'abc', '1e9999']) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/agent/telemetry',
        payload: { test_result_id: id, ssid: 'a', network_info: 'b', os_info: 'c' },
      });
      expect(res.statusCode, `id=${String(id)}`).toBe(400);
    }
    expect(repo.calls).toHaveLength(0);
  });

  it('caps over-long telemetry fields before the DAL is called', async () => {
    const repo = fakeAgentRepo(new Set([42]));
    app = await buildApp({ agentTelemetryRepository: repo });

    const res = await app.inject({
      method: 'POST',
      url: '/api/agent/telemetry',
      payload: {
        test_result_id: 42,
        ssid: 'S'.repeat(1000),
        network_info: 'N'.repeat(2000),
        os_info: 'O'.repeat(2000),
      },
    });

    expect(res.statusCode).toBe(200);
    const call = repo.calls[0]!;
    expect(call.telemetry.ssid.length).toBe(255);
    expect(call.telemetry.network_info.length).toBe(512);
    expect(call.telemetry.os_info.length).toBe(512);
  });

  it('returns 503 (not a leaking 500) when the DAL update fails', async () => {
    const repo: AgentTelemetryRepository = {
      async updateAgentTelemetry() {
        throw Object.assign(new Error('value too long for type character varying(255)'), {
          code: '22001',
        });
      },
    };
    app = await buildApp({ agentTelemetryRepository: repo });

    const res = await app.inject({
      method: 'POST',
      url: '/api/agent/telemetry',
      payload: { test_result_id: 42, ssid: 'a', network_info: 'b', os_info: 'c' },
    });

    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'telemetry_not_stored' });
    // No internal error detail leaks into the response.
    expect(JSON.stringify(res.json())).not.toContain('character varying');
  });
});
