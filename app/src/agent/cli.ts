/**
 * Telemetry_Agent CLI entrypoint (Task 16.3).
 *
 * A self-contained, standalone Node script that ties the two halves of the
 * downloadable agent together: it collects host telemetry (SSID / network /
 * OS — `./collectors.ts`) and submits it to the portal's intake endpoint with
 * connect-timeout + retry (`./submit.ts`), then reports the outcome to the
 * operator (Req 6.2, 6.3, 6.6, 6.7).
 *
 * Configuration is read from CLI args and/or environment variables:
 *  - `--id <n>`   / `TELEMETRY_TEST_RESULT_ID` — the Test_Result id to associate.
 *  - `--url <u>`  / `TELEMETRY_BASE_URL`        — the portal base URL.
 *
 * Usage:
 *   node dist/agent/cli.js --id 42 --url https://portal.example
 *   TELEMETRY_TEST_RESULT_ID=42 TELEMETRY_BASE_URL=https://portal.example node dist/agent/cli.js
 *
 * The collectors' command runner and the submitter's HTTP client are injected
 * (see `runAgent`), so this file's `main` wires the real, side-effecting
 * implementations while the logic stays unit-testable.
 *
 * Requirements: 6.2, 6.3, 6.6, 6.7
 */

import { execFile } from 'node:child_process';
import { collectTelemetry, type CommandRunner } from './collectors.js';
import {
  submitTelemetry,
  createFetchPost,
  type PostFn,
  type SleepFn,
  type SubmitOutcome,
} from './submit.js';

/** Parsed agent configuration from args/env. */
export interface AgentConfig {
  testResultId: number;
  baseUrl: string;
}

/**
 * Parse the agent configuration from CLI args and environment variables. CLI
 * args take precedence over env. Returns `{ ok: false, error }` with an
 * operator-facing message when required config is missing or invalid, so the
 * CLI can print it and exit non-zero.
 *
 * @param argv - Process args *after* `node script.js` (i.e. `process.argv.slice(2)`).
 * @param env - Environment map (defaults to `process.env`).
 */
export function parseConfig(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): { ok: true; config: AgentConfig } | { ok: false; error: string } {
  let idArg: string | undefined;
  let urlArg: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--id') {
      idArg = argv[++i];
    } else if (a === '--url') {
      urlArg = argv[++i];
    } else if (a?.startsWith('--id=')) {
      idArg = a.slice('--id='.length);
    } else if (a?.startsWith('--url=')) {
      urlArg = a.slice('--url='.length);
    }
  }

  const rawId = idArg ?? env.TELEMETRY_TEST_RESULT_ID;
  const rawUrl = urlArg ?? env.TELEMETRY_BASE_URL;

  if (rawId === undefined || rawId.trim() === '') {
    return {
      ok: false,
      error: 'Missing test result id. Pass --id <n> or set TELEMETRY_TEST_RESULT_ID.',
    };
  }
  const testResultId = Number(rawId);
  if (!Number.isInteger(testResultId) || testResultId <= 0) {
    return { ok: false, error: `Invalid test result id: ${rawId}` };
  }

  if (rawUrl === undefined || rawUrl.trim() === '') {
    return {
      ok: false,
      error: 'Missing portal URL. Pass --url <u> or set TELEMETRY_BASE_URL.',
    };
  }

  return { ok: true, config: { testResultId, baseUrl: rawUrl.trim() } };
}

/** Dependencies injected into {@link runAgent} for testability. */
export interface RunAgentDeps {
  /** Command runner used by the SSID collector. */
  run: CommandRunner;
  /** HTTP client used by the submitter. */
  post: PostFn;
  /** Backoff sleep; forwarded to the submitter. */
  sleep?: SleepFn;
  /** Per-attempt connect timeout in ms; forwarded to the submitter. */
  timeoutMs?: number;
  /** Retries after the first attempt; forwarded to the submitter. */
  maxRetries?: number;
  /** Backoff between attempts in ms; forwarded to the submitter. */
  backoffMs?: number;
  /** Platform override (defaults to the current platform inside collectors). */
  platform?: NodeJS.Platform;
}

/**
 * Collect telemetry and submit it, returning the {@link SubmitOutcome}.
 *
 * This is the testable core of the agent: collectors and the HTTP client are
 * injected, so a test can exercise the full collect-then-submit-with-retry path
 * (including the 4-attempt / 3-retry connect-failure behavior) without real
 * subprocesses, network, or wall-clock waits.
 *
 * @param config - Parsed target (test result id + portal base URL).
 * @param deps - Injected runner / HTTP client / timing seams.
 */
export async function runAgent(
  config: AgentConfig,
  deps: RunAgentDeps,
): Promise<SubmitOutcome> {
  const telemetry = await collectTelemetry(deps.run, deps.platform);
  return submitTelemetry(config.baseUrl, config.testResultId, telemetry, {
    post: deps.post,
    sleep: deps.sleep,
    timeoutMs: deps.timeoutMs,
    maxRetries: deps.maxRetries,
    backoffMs: deps.backoffMs,
  });
}

/**
 * Turn a {@link SubmitOutcome} into an operator-facing message plus a process
 * exit code (0 on success, non-zero otherwise) (Req 6.7).
 */
export function describeOutcome(outcome: SubmitOutcome): {
  message: string;
  exitCode: number;
} {
  switch (outcome.kind) {
    case 'success':
      return {
        message: `Telemetry submitted successfully (HTTP ${outcome.status}) after ${outcome.attempts} attempt(s).`,
        exitCode: 0,
      };
    case 'rejected':
      return {
        message: `Telemetry submission was rejected by the service (HTTP ${outcome.status}). The test result may not exist.`,
        exitCode: 1,
      };
    case 'connect_failed':
      return {
        message: `Telemetry submission failed: could not reach the portal after ${outcome.attempts} attempt(s). Please check your connection and try again.`,
        exitCode: 2,
      };
  }
}

/**
 * A real {@link CommandRunner} built on `child_process.execFile`.
 *
 * Resolves with stdout on exit 0 and rejects on a missing binary, non-zero
 * exit, or timeout — exactly the "reject on failure" contract the collectors
 * expect, so a failed command collapses to `''` (Req 6.6). A short per-command
 * timeout keeps a hung tool from stalling the agent.
 */
export function createExecFileRunner(timeoutMs = 5_000): CommandRunner {
  return (command, args) =>
    new Promise<string>((resolve, reject) => {
      execFile(
        command,
        [...args],
        { timeout: timeoutMs, windowsHide: true },
        (error, stdout) => {
          if (error) {
            reject(error);
            return;
          }
          resolve(stdout.toString());
        },
      );
    });
}

/**
 * CLI `main`: parse config, wire the real runner + fetch client, run the agent,
 * print the operator message, and exit with the mapped code. Kept thin so the
 * logic in {@link runAgent} / {@link describeOutcome} stays testable.
 */
export async function main(
  argv: readonly string[] = process.argv.slice(2),
): Promise<number> {
  const parsed = parseConfig(argv);
  if (!parsed.ok) {
    // eslint-disable-next-line no-console
    console.error(parsed.error);
    return 64; // EX_USAGE
  }

  const outcome = await runAgent(parsed.config, {
    run: createExecFileRunner(),
    post: createFetchPost(),
  });

  const { message, exitCode } = describeOutcome(outcome);
  if (exitCode === 0) {
    // eslint-disable-next-line no-console
    console.log(message);
  } else {
    // eslint-disable-next-line no-console
    console.error(message);
  }
  return exitCode;
}

// Execute when run directly (not when imported by tests). The `import.meta.url`
// / argv[1] comparison is the standard ESM "is this the entry module" check.
const isDirectRun =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] !== undefined &&
  import.meta.url === new URL(`file://${process.argv[1]}`).href;

if (isDirectRun) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      // eslint-disable-next-line no-console
      console.error('Telemetry agent crashed unexpectedly:', err);
      process.exitCode = 70; // EX_SOFTWARE
    },
  );
}
