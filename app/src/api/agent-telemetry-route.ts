/**
 * `POST /api/agent/telemetry` — the Agent Intake API (Task 16.1).
 *
 * Registered as a Fastify plugin. Accepts an {@link AgentTelemetryBody} from the
 * optional downloadable Telemetry_Agent and associates the agent-collected
 * SSID / network-interface / OS details with an existing Test_Result
 * (design.md "5. Agent Intake API").
 *
 * Behavior (Req 6.4, 6.5, 6.6):
 *  - The body is validated minimally: `test_result_id` must be present and a
 *    number (a numeric string is accepted and coerced, since the agent may send
 *    the id it embedded from the results page as text); `ssid`/`network_info`/
 *    `os_info` are strings that default to `''` when omitted. Empty strings are
 *    accepted and stored exactly as provided — the agent submits `""` for any
 *    field it could not determine (Req 6.6). A clearly malformed body (not an
 *    object, or a missing/non-numeric `test_result_id`, or a non-string
 *    telemetry field) is rejected with `400 { error: 'invalid_body' }` and
 *    nothing is stored.
 *  - The handler calls `repository.updateAgentTelemetry(id, { ssid,
 *    network_info, os_info })`. That DAL operation returns `true` when a row was
 *    updated and `false` when the id does not exist, so no separate existence
 *    probe is needed.
 *  - On `true` -> `200 { updated: true }` (Req 6.4).
 *  - On `false` -> `404 { error: 'test_result_not_found' }` with no store change
 *    (Req 6.5).
 *
 * Injection: the repository (narrowed to just `updateAgentTelemetry`) is
 * injectable via plugin options so tests can supply a fake without a database.
 * In production `buildApp` passes a repository built from the TLS pool.
 *
 * Requirements: 6.4, 6.5, 6.6
 */

import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import type { TestResultsRepository } from '../db/testResults.js';

/**
 * The minimal data-access surface the agent-intake route needs: just the
 * telemetry update. `TestResultsRepository` satisfies this, but narrowing the
 * dependency keeps the route decoupled from the rest of the DAL and easy to
 * fake in tests.
 */
export interface AgentTelemetryRepository {
  /**
   * Set the agent-supplied telemetry on an existing row, returning `true` when
   * a row was updated and `false` when the id does not exist (Req 6.4, 6.5).
   */
  updateAgentTelemetry(
    id: number,
    telemetry: { ssid: string; network_info: string; os_info: string },
  ): Promise<boolean>;
}

/** Options for the agent-telemetry-route plugin. */
export interface AgentTelemetryRouteOptions {
  /**
   * Data access layer used to persist the agent telemetry. Injectable so tests
   * can supply a fake; in production `buildApp` builds one from the TLS pool.
   */
  repository: AgentTelemetryRepository;
}

/** A validated agent-intake payload ready to persist. */
interface ValidatedTelemetry {
  test_result_id: number;
  ssid: string;
  network_info: string;
  os_info: string;
}

/**
 * Coerce a `test_result_id` from the body into a positive integer, or return
 * `null` when it is absent/non-numeric. Accepts a number or a numeric string
 * (the agent embeds the id from the results page and may send it as text).
 */
function coerceId(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isInteger(n) && n > 0 ? n : null;
  }
  return null;
}

/**
 * Coerce a telemetry string field. `undefined`/omitted becomes `''` (the field
 * defaults to empty); a string (including `''`) passes through unchanged so an
 * agent-submitted empty value is stored as provided (Req 6.6). Any non-string,
 * non-undefined value is rejected by returning `null`.
 */
function coerceField(value: unknown): string | null {
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  return null;
}

/**
 * Length caps mirroring the DB column widths / the results route, so an
 * over-long agent-supplied value is truncated in code rather than triggering a
 * Postgres length error (22001). `ssid` is VARCHAR(255); network_info/os_info
 * are TEXT but bounded to a sane size to prevent storage abuse.
 */
const AGENT_TEXT_CAPS = { ssid: 255, network_info: 512, os_info: 512 } as const;

/** Truncate `v` to at most `max` characters. */
function cap(v: string, max: number): string {
  return v.length > max ? v.slice(0, max) : v;
}

/**
 * Validate the client-supplied body minimally and, on success, return the
 * normalized telemetry. On failure return `null` (the caller replies 400).
 */
export function validateAgentTelemetry(body: unknown): ValidatedTelemetry | null {
  if (typeof body !== 'object' || body === null) return null;
  const b = body as Record<string, unknown>;

  const id = coerceId(b.test_result_id);
  if (id === null) return null;

  const ssid = coerceField(b.ssid);
  const network_info = coerceField(b.network_info);
  const os_info = coerceField(b.os_info);
  if (ssid === null || network_info === null || os_info === null) return null;

  // Cap each field so an over-long value cannot overflow its DB column.
  return {
    test_result_id: id,
    ssid: cap(ssid, AGENT_TEXT_CAPS.ssid),
    network_info: cap(network_info, AGENT_TEXT_CAPS.network_info),
    os_info: cap(os_info, AGENT_TEXT_CAPS.os_info),
  };
}

/**
 * Fastify plugin registering `POST /api/agent/telemetry`.
 *
 * Validates the body, then updates the target row via the injected repository,
 * returning `200 { updated: true }` on success and
 * `404 { error: 'test_result_not_found' }` when the id does not exist.
 */
export const agentTelemetryRoutePlugin: FastifyPluginAsync<
  AgentTelemetryRouteOptions
> = async (app: FastifyInstance, opts: AgentTelemetryRouteOptions) => {
  const { repository } = opts;

  app.post('/api/agent/telemetry', async (request, reply) => {
    // 1. Minimal validation: object with a numeric id and string fields
    //    (empty strings allowed and stored as-is) (Req 6.6).
    const telemetry = validateAgentTelemetry(request.body);
    if (telemetry === null) {
      return reply.code(400).send({ error: 'invalid_body' });
    }

    // 2. Update the target row. `false` means the id does not exist, so no
    //    store change occurred (Req 6.5); `true` means the row was updated
    //    with the exact fields, including empty strings (Req 6.4). A DB failure
    //    is caught and returned as a clean 503 so no internal error detail
    //    leaks to the caller.
    let updated: boolean;
    try {
      updated = await repository.updateAgentTelemetry(telemetry.test_result_id, {
        ssid: telemetry.ssid,
        network_info: telemetry.network_info,
        os_info: telemetry.os_info,
      });
    } catch (error) {
      app.log.error(
        { err: error },
        'agent_telemetry_not_stored: failed to update Test_Result telemetry',
      );
      return reply.code(503).send({ error: 'telemetry_not_stored' });
    }

    if (!updated) {
      return reply.code(404).send({ error: 'test_result_not_found' });
    }

    return reply.code(200).send({ updated: true });
  });
};

export default agentTelemetryRoutePlugin;
