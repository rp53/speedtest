/**
 * Fail-fast startup env validation wiring (Task 2.3).
 *
 * On boot the entrypoint calls `assertEnvOrExit`, which validates the raw
 * environment with the pure `validateEnv` function (Task 2.1) and, on failure,
 * logs each missing/empty required variable BY NAME and terminates startup
 * before any request is served (Req 5.11, 7.5).
 *
 * Termination is immediate (synchronous return of a failure result / thrown
 * error at the entrypoint), so the < 30s bound of Req 7.5 is satisfied trivially
 * — validation touches only the in-memory env map and never blocks.
 *
 * Security: this module logs variable NAMES only, never their values, so no
 * secret (e.g. DB_PASSWORD, ENTRA_CLIENT_ID) is ever echoed to logs
 * (design.md "Security & privacy" — Property 18 without echoing secret values).
 *
 * This helper does NOT re-implement validation; it delegates to `validateEnv`.
 *
 * Requirements: 5.11, 7.5
 */
import {
  validateEnv,
  type EnvMap,
  type RequiredEnvVar,
  type ValidateEnvSuccess,
} from './index.js';

/**
 * Minimal logger surface this helper depends on. Fastify's logger and the
 * console both satisfy it, and tests can pass a spy. Kept narrow on purpose so
 * the helper stays trivially testable.
 */
export interface StartupLogger {
  error: (msg: string) => void;
}

/**
 * Outcome of the fail-fast check. On success the caller receives the validated
 * required-variable record; on failure it receives the exact set of
 * missing/empty names (already logged by this helper).
 */
export type AssertEnvResult =
  | { ok: true; env: ValidateEnvSuccess['env'] }
  | { ok: false; missing: RequiredEnvVar[] };

/**
 * Validate the environment and, on failure, log each missing/empty required
 * variable by name.
 *
 * Pure with respect to the process: it does not read `process.env` itself
 * (the caller supplies `env`) and it does not call `process.exit`. It only
 * validates and logs, then returns the outcome. This keeps it unit-testable —
 * the entrypoint (`server.ts`) owns the actual process termination based on the
 * returned `ok` flag.
 *
 * Logging contract (Req 5.11, 7.5):
 *  - One clear summary line naming the count of missing variables.
 *  - One line per missing variable, identifying it BY NAME only (never value).
 */
export function assertEnvOrExit(env: EnvMap, logger: StartupLogger): AssertEnvResult {
  const result = validateEnv(env);

  if (result.ok) {
    return { ok: true, env: result.env };
  }

  // Failure: log each missing/empty required variable by name. We deliberately
  // log only names — never the (possibly secret) values behind them.
  logger.error(
    `Startup aborted: ${result.missing.length} required environment variable(s) are missing or empty. ` +
      `The service will not start or serve requests until they are set.`,
  );
  for (const name of result.missing) {
    logger.error(`Missing or empty required environment variable: ${name}`);
  }

  return { ok: false, missing: result.missing };
}
