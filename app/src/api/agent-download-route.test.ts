import { describe, it, expect, afterEach } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import type {
  InsertTestResult,
  TestResultsRepository,
} from '../db/testResults.js';
import { AGENT_DOWNLOAD_PATH, AGENT_DOWNLOAD_FILENAME } from '../agent/download.js';
import { createBuildingCatalog, type BuildingCatalog } from '../buildings/catalog.js';

/** A small fixed catalog so the browser-only submission resolves its building. */
function testCatalog(): BuildingCatalog {
  return createBuildingCatalog([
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
 * tests can assert the browser-only insert shape without a database. This is
 * intentionally minimal and never involves the Telemetry_Agent (Req 6.8).
 */
function fakeRepo(id = 501): TestResultsRepository & { last?: InsertTestResult } {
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

/** A valid browser-only submission body (no agent-collected fields). */
function browserOnlyBody(): Record<string, unknown> {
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
    building: '507',
    floor: 1,
    room: '101',
    ticket_number: 'INC-42',
    client_log: 'client log line',
  };
}

describe('GET /agent/download (Task 16.4, Req 6.1)', () => {
  let app: FastifyInstance | undefined;
  let dir: string | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
    if (dir) {
      await rm(dir, { recursive: true, force: true });
      dir = undefined;
    }
  });

  it('serves the agent script with 200, a JS content-type, and an attachment filename', async () => {
    dir = await mkdtemp(join(tmpdir(), 'agent-download-'));
    const scriptPath = join(dir, 'cli.js');
    const scriptBody = '#!/usr/bin/env node\nconsole.log("telemetry agent");\n';
    await writeFile(scriptPath, scriptBody, 'utf8');

    app = await buildApp({ agentScriptPath: scriptPath });

    const res = await app.inject({ method: 'GET', url: AGENT_DOWNLOAD_PATH });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/javascript');
    expect(res.headers['content-disposition']).toBe(
      `attachment; filename="${AGENT_DOWNLOAD_FILENAME}"`,
    );
    expect(res.body).toBe(scriptBody);
  });

  it('is always registered even with no repository or auth configured', async () => {
    dir = await mkdtemp(join(tmpdir(), 'agent-download-'));
    const scriptPath = join(dir, 'cli.js');
    await writeFile(scriptPath, 'console.log(1);', 'utf8');

    app = await buildApp({ agentScriptPath: scriptPath, env: {} });

    const res = await app.inject({ method: 'GET', url: AGENT_DOWNLOAD_PATH });
    expect(res.statusCode).toBe(200);
  });

  it('responds 503 agent_unavailable when the script is missing (no crash)', async () => {
    app = await buildApp({ agentScriptPath: '/nonexistent/path/cli.js' });

    const res = await app.inject({ method: 'GET', url: AGENT_DOWNLOAD_PATH });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'agent_unavailable' });
  });
});

describe('browser-only operation (Task 16.4, Req 6.8)', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  it('persists a Test_Result with null agent fields when no agent runs and returns 201', async () => {
    const repo = fakeRepo(888);
    // No agent involved anywhere: a plain results submission.
    app = await buildApp({ resultsRepository: repo, buildingCatalog: testCatalog() });

    const res = await app.inject({
      method: 'POST',
      url: '/api/results',
      payload: browserOnlyBody(),
    });

    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ id: 888 });

    // The persisted row carries null agent fields — the browser cannot supply
    // ssid/network_info/os_info, and no agent ran (Req 6.8).
    const row = repo.last!;
    expect(row.ssid).toBeNull();
    expect(row.network_info).toBeNull();
    expect(row.os_info).toBeNull();
  });
});
