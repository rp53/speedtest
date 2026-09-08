/**
 * `GET /agent/download` — the Telemetry_Agent download route (Task 16.4).
 *
 * The Portal provides a download link for the optional Telemetry_Agent (Req
 * 6.1). This route serves the built, standalone agent script (`dist/agent/
 * cli.js`) as a file download: `content-type: application/javascript` plus a
 * `Content-Disposition: attachment; filename="txst-telemetry-agent.js"` header
 * so a browser saves it rather than executing it inline.
 *
 * The completion view (Task 14.4) renders the link produced by
 * {@link agentDownloadInfo} (from `../agent/download.ts`), embedding the just-
 * persisted `test_result_id` into the accompanying run command. This route only
 * serves the agent bytes; it takes no id and is fully independent of any
 * particular Test_Result.
 *
 * Browser-only guarantee (Req 6.8): the agent is entirely optional. The Portal
 * persists a Test_Result with null agent fields when no agent runs (see
 * `../api/results-route.ts`, which inserts `ssid`/`network_info`/`os_info` as
 * null). This download route is the *only* agent touch-point in the request
 * path, and nothing in results submission depends on it.
 *
 * The path to the built agent script is injectable via plugin options so tests
 * can point at a fixture without a prior `tsc` build; in production it defaults
 * to `dist/agent/cli.js` resolved relative to this compiled module.
 *
 * Requirements: 6.1, 6.8
 */

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { AGENT_DOWNLOAD_PATH, AGENT_DOWNLOAD_FILENAME } from '../agent/download.js';

/** Options for the agent-download-route plugin. */
export interface AgentDownloadRouteOptions {
  /**
   * Absolute path to the built, standalone agent script to serve. Defaults to
   * `dist/agent/cli.js` resolved relative to this compiled module
   * (`dist/api/agent-download-route.js` -> `../agent/cli.js`). Injectable so
   * tests can serve a fixture file.
   */
  agentScriptPath?: string;
}

/**
 * Resolve the default path to the built agent script relative to this module.
 * At runtime this file lives at `dist/api/agent-download-route.js`, so the
 * built agent CLI is at `../agent/cli.js`.
 */
function defaultAgentScriptPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, '../agent/cli.js');
}

/**
 * Fastify plugin registering `GET /agent/download`.
 *
 * Reads the built agent script at request time and streams it back as an
 * attachment. When the script cannot be read (e.g. the app was started without
 * a build), responds `503 { error: 'agent_unavailable' }` and logs the error,
 * so a missing bundle never crashes the route.
 */
export const agentDownloadRoutePlugin: FastifyPluginAsync<
  AgentDownloadRouteOptions
> = async (app: FastifyInstance, opts: AgentDownloadRouteOptions) => {
  const agentScriptPath = opts.agentScriptPath ?? defaultAgentScriptPath();

  app.get(AGENT_DOWNLOAD_PATH, async (_request, reply) => {
    let script: Buffer;
    try {
      script = await readFile(agentScriptPath);
    } catch (error) {
      app.log.error(
        { err: error },
        'agent_unavailable: could not read the Telemetry_Agent script for download',
      );
      return reply.code(503).send({ error: 'agent_unavailable' });
    }

    return reply
      .code(200)
      .header('content-type', 'application/javascript; charset=utf-8')
      .header(
        'content-disposition',
        `attachment; filename="${AGENT_DOWNLOAD_FILENAME}"`,
      )
      .send(script);
  });
};

export default agentDownloadRoutePlugin;
