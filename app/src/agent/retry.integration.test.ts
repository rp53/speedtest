import { describe, it, expect } from 'vitest';
import {
  runAgent,
  describeOutcome,
  type RunAgentDeps,
} from './cli.js';
import type { CommandRunner } from './collectors.js';
import type { PostFn, SleepFn } from './submit.js';

/**
 * Integration test for the Telemetry_Agent retry-then-report path (Task 16.5,
 * Req 6.7).
 *
 * Where the unit tests in `submit.test.ts` and `cli.test.ts` verify individual
 * seams (the submit-level attempt count, config parsing, per-outcome message
 * shape), this test exercises the *full end-to-end operator-report path* the
 * requirement describes: collect -> submit-with-retry against an unreachable
 * service -> map the exhausted outcome to what the operator actually sees.
 *
 * Req 6.7: "IF the Telemetry_Agent cannot connect to the Telemetry_Service
 * within 30 seconds, THEN THE Telemetry_Agent SHALL retry the submission up to
 * 3 times and, upon exhausting the retry attempts, SHALL indicate the
 * submission failure to the operator."
 *
 * The service is made "unreachable" by an injected `post` that always rejects
 * (simulating a connect timeout / transport error), paired with a no-op sleep
 * so the 3 backoffs cost no wall-clock time. We assert the whole chain:
 *  - exactly 4 attempts are made (1 initial + 3 retries);
 *  - the outcome is `connect_failed`;
 *  - `describeOutcome` (the report step) maps it to a non-zero exit code and an
 *    operator-facing failure message that names the attempts.
 */

/** A collector runner that always yields an SSID, so the collect step succeeds. */
const okRunner: CommandRunner = async () => 'Current Wi-Fi Network: TXST-WiFi\n';

/** A no-op backoff sleep so retries are instant. */
const noopSleep: SleepFn = async () => {};

describe('agent retry-then-report against an unreachable service (integration — Req 6.7)', () => {
  it('retries 3 times then reports the failure to the operator with a non-zero exit', async () => {
    // "Unreachable within 30s": every attempt rejects as a connect failure.
    let attempts = 0;
    let lastTimeoutMs: number | undefined;
    const post: PostFn = async (_url, _payload, timeoutMs) => {
      attempts++;
      lastTimeoutMs = timeoutMs;
      throw new Error('ETIMEDOUT');
    };

    const deps: RunAgentDeps = {
      run: okRunner,
      post,
      sleep: noopSleep,
      // Real 30s connect timeout is what Req 6.7 describes; we pass it through
      // so the value is asserted, but the no-op sleep keeps the test instant.
      timeoutMs: 30_000,
      maxRetries: 3,
      backoffMs: 1_000,
      platform: 'darwin',
    };

    // End-to-end: collect + submit-with-retry.
    const outcome = await runAgent(
      { testResultId: 42, baseUrl: 'http://portal.example' },
      deps,
    );

    // The retry policy: 1 initial attempt + 3 retries = exactly 4 attempts.
    expect(outcome).toEqual({ kind: 'connect_failed', attempts: 4 });
    expect(attempts).toBe(4);
    // Each attempt used the 30s connect timeout from Req 6.7.
    expect(lastTimeoutMs).toBe(30_000);

    // The "report failure to the operator" half of Req 6.7: the exhausted
    // outcome maps to a non-zero exit code and an operator-facing message.
    const report = describeOutcome(outcome);
    expect(report.exitCode).not.toBe(0);
    expect(report.message).toMatch(/fail/i);
    // The message surfaces the number of attempts made before giving up.
    expect(report.message).toContain('4');
  });
});
