/**
 * Agent download link/command helper (Task 16.4).
 *
 * The Portal provides a download link for the optional Telemetry_Agent (Req
 * 6.1). The completion view (Task 14.4) renders that link once a Test_Result
 * has been persisted, embedding the returned `test_result_id` so the operator
 * can run the downloaded agent against the exact row that was just created.
 *
 * This module holds the *pure*, framework-free helper that builds the download
 * URL and the runnable command string from a `test_result_id` and the portal
 * base URL. Keeping it pure makes it trivially unit-testable and lets both the
 * server (to render the completion view) and any tooling reuse the same
 * canonical strings. The HTTP route that actually serves the agent bundle lives
 * in `../api/agent-download-route.ts`.
 *
 * Requirements: 6.1
 */

/** The path the agent download route is registered at (see agent-download-route.ts). */
export const AGENT_DOWNLOAD_PATH = '/agent/download';

/** The filename the downloaded agent is saved as (Content-Disposition). */
export const AGENT_DOWNLOAD_FILENAME = 'txst-telemetry-agent.js';

/**
 * The link + command the completion view surfaces for the Telemetry_Agent
 * (Req 6.1). `downloadUrl` points at the download route; `runCommand` shows the
 * operator exactly how to run the downloaded script against this Test_Result,
 * embedding the id and the portal base URL.
 */
export interface AgentDownloadInfo {
  /** Absolute (or root-relative) URL the download link points at. */
  downloadUrl: string;
  /** The Test_Result id embedded into the run command. */
  testResultId: number;
  /**
   * A copy-pasteable command that runs the downloaded agent against this
   * Test_Result, e.g. `node txst-telemetry-agent.js --id 42 --url https://portal`.
   */
  runCommand: string;
}

/**
 * Trim any trailing slashes from a base URL so path concatenation never yields
 * a double slash. Returns `''` unchanged (root-relative mode).
 */
function trimTrailingSlash(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '');
}

/**
 * Build the {@link AgentDownloadInfo} for a persisted Test_Result (Req 6.1).
 *
 * The `downloadUrl` is `<baseUrl>/agent/download` (or just `/agent/download`
 * when `baseUrl` is empty, so the link works relative to the current origin).
 * The `runCommand` embeds the id and base URL as the CLI flags the agent parses
 * (`--id <testResultId> --url <baseUrl>` — see `cli.ts`/`parseConfig`).
 *
 * Pure and total: it never touches the network or filesystem and returns the
 * same strings for the same inputs.
 *
 * @param testResultId - The id returned by `POST /api/results`.
 * @param baseUrl - The portal base URL (e.g. `https://portal.example`). Pass
 *   `''` to produce a root-relative download URL and a bare `--url` value.
 */
export function agentDownloadInfo(
  testResultId: number,
  baseUrl = '',
): AgentDownloadInfo {
  const base = trimTrailingSlash(baseUrl);
  const downloadUrl = `${base}${AGENT_DOWNLOAD_PATH}`;
  // The `--url` value the agent submits telemetry against: the portal origin.
  // When no base URL is known, fall back to the download URL's origin-relative
  // form so the command is still well-formed and self-documenting.
  const runUrl = base === '' ? '<portal-url>' : base;
  const runCommand = `node ${AGENT_DOWNLOAD_FILENAME} --id ${testResultId} --url ${runUrl}`;

  return { downloadUrl, testResultId, runCommand };
}
