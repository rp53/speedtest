/**
 * Server entrypoint for the TXST Speedtest Portal application service.
 *
 * Builds the Fastify app and starts listening. Runtime configuration (host,
 * port, and everything else) is read from environment variables only (Req 7.3).
 *
 * Startup order (nothing serves requests until all pass):
 *  1. Fail-fast env validation (Task 2.3): validate the required-variable
 *     schema; on failure log each missing/empty variable by name and terminate
 *     within 30s (Req 5.11, 7.5).
 *  2. Results_Database connect check (Task 3.2): build the TLS pool from the
 *     validated connection params and verify connectivity within 30s; if a
 *     connection cannot be established, log a Results_Database connection-failed
 *     error and terminate startup (Req 7.6, 9.4). TLS is mandatory with no
 *     plaintext fallback.
 *
 * Graceful shutdown (Task 18) is added around this bootstrap later.
 */
import { buildApp } from './app.js';
import { assertEnvOrExit } from './config/startup.js';
import { createPool, verifyConnection } from './db/index.js';
import { registerShutdownSignals } from './shutdown.js';

const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? '0.0.0.0';

/** Max time to wait for the Results_Database connect check at startup (Req 7.6). */
const DB_CONNECT_TIMEOUT_MS = 30_000;

async function main(): Promise<void> {
  // Step 1 — Fail-fast env validation BEFORE building the app, binding a port,
  // or touching the database, so an under-configured container never serves
  // requests (Req 5.11, 7.5). Log to the console here since the Fastify logger
  // is not yet constructed; only variable NAMES are logged, never their
  // (possibly secret) values.
  const envCheck = assertEnvOrExit(process.env, {
    error: (msg) => console.error(msg),
  });

  if (!envCheck.ok) {
    // Terminate startup immediately, without serving requests. Non-zero exit
    // code signals a configuration failure to the container runtime.
    process.exit(1);
    return;
  }

  // Step 2 — Results_Database connectivity check over TLS (Req 7.6, 9.4). Build
  // the pool from the validated connection params, enforcing an encrypted
  // connection with no plaintext fallback, then run a trivial query bounded to
  // 30s. On any failure (unreachable host, TLS handshake failure, auth error,
  // or timeout), log a Results_Database connection-failed error and terminate.
  const pool = createPool(envCheck.env, {
    tlsEnv: process.env,
    connectionTimeoutMs: DB_CONNECT_TIMEOUT_MS,
  });

  try {
    await verifyConnection(pool, DB_CONNECT_TIMEOUT_MS);
  } catch (err) {
    console.error(
      'Startup aborted: Results_Database connection failed. ' +
        'Could not establish an encrypted connection to the database within ' +
        `${DB_CONNECT_TIMEOUT_MS / 1000}s.`,
    );
    console.error(err instanceof Error ? err.message : String(err));
    // Release the pool before exiting; ignore any teardown error.
    await pool.end().catch(() => {});
    process.exit(1);
    return;
  }

  const app = await buildApp({ logger: true, pool });

  try {
    await app.listen({ port: PORT, host: HOST });
  } catch (err) {
    app.log.error(err);
    await pool.end().catch(() => {});
    process.exit(1);
    return;
  }

  // Step 3 — Graceful shutdown (Task 18.2, Req 7.7). Once the server is
  // listening, register SIGTERM/SIGINT handlers that stop accepting new
  // requests (app.close()) and release in-flight Results_Database operations
  // (pool.end()) within a 15s budget, then exit; if the budget is exceeded the
  // helper force-exits so a hung connection cannot hold the container open.
  registerShutdownSignals({
    app,
    pool,
    logger: {
      info: (msg) => app.log.info(msg),
      error: (msg) => app.log.error(msg),
    },
  });
}

void main();
