/**
 * Agent module.
 *
 * Owns the downloadable Telemetry_Agent — the collectors that gather host
 * telemetry a browser cannot read (SSID / network interfaces / OS), and the
 * submit-with-retry logic that posts that telemetry to the portal's intake
 * endpoint `POST /api/agent/telemetry` against a Test_Result id (Task 16.3).
 *
 * The agent intake API (the server side, Task 16.1) lives in
 * `../api/agent-telemetry-route.ts`.
 *
 * Requirements: 6.2, 6.3, 6.6, 6.7
 */

export {
  collectOsInfo,
  formatOsInfo,
  collectNetworkInfo,
  collectSsid,
  collectTelemetry,
  parseMacNetworksetup,
  parseNmcli,
  parseWindowsNetsh,
  type CommandRunner,
  type OsInfo,
  type CollectedTelemetry,
} from './collectors.js';

export {
  submitTelemetry,
  intakeUrl,
  realSleep,
  createFetchPost,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_MAX_RETRIES,
  DEFAULT_BACKOFF_MS,
  type PostFn,
  type PostResult,
  type SleepFn,
  type SubmitDeps,
  type SubmitOutcome,
  type AgentSubmissionPayload,
} from './submit.js';

export {
  parseConfig,
  runAgent,
  describeOutcome,
  createExecFileRunner,
  main,
  type AgentConfig,
  type RunAgentDeps,
} from './cli.js';

// Task 16.4 — the pure agent download link/command helper (Req 6.1).
export {
  agentDownloadInfo,
  AGENT_DOWNLOAD_PATH,
  AGENT_DOWNLOAD_FILENAME,
  type AgentDownloadInfo,
} from './download.js';
