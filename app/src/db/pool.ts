/**
 * TLS PostgreSQL connection pool and startup connectivity check (Task 3.2).
 *
 * The Application/API Service reaches the Results_Database (Amazon RDS for
 * PostgreSQL) over an encrypted (TLS) connection with NO plaintext fallback
 * (design.md "Transport to RDS", Req 9.4). Connection parameters come from
 * validated environment variables only (Req 3.7, 7.3); nothing is baked in.
 *
 * Two seams live here:
 *  - {@link poolConfigFromEnv} — maps validated env into a `pg` PoolConfig,
 *    always attaching a mandatory `ssl` block so the driver negotiates TLS.
 *    Pure and unit-testable without a live database.
 *  - {@link createPool} — constructs a `pg` Pool from that config.
 *  - {@link verifyConnection} — runs a trivial `SELECT 1` against the pool and
 *    rejects if a connection cannot be established within `timeoutMs`
 *    (default 30s). The entrypoint uses this as the startup connect check:
 *    on failure it terminates startup and logs a Results_Database
 *    connection-failed error (Req 7.6).
 *
 * TLS enforcement:
 *  - `ssl` is ALWAYS present on the config, so `pg` will attempt a TLS
 *    handshake. There is no code path that produces a plaintext config.
 *  - `ssl.require` is set true to signal that encryption is mandatory.
 *  - Certificate verification (`rejectUnauthorized`) and an optional CA
 *    certificate are configurable via env (see {@link TlsEnvOptions}), but the
 *    connection is never downgraded to plaintext regardless of those toggles.
 *
 * Requirements: 3.7, 7.4, 7.6, 9.4
 */
import { Pool, type PoolConfig } from 'pg';
import type { RequiredEnvVar } from '../config/index.js';

/** The validated required-variable record produced by `validateEnv`. */
type ValidatedEnv = Record<RequiredEnvVar, string>;

/**
 * Optional TLS-tuning environment variables.
 *
 * These are NOT in the required set (their absence never fails startup) and
 * they can only tighten or supply certificate material for the mandatory TLS
 * connection — they can never disable TLS.
 *
 *  - `DB_SSL_REJECT_UNAUTHORIZED`: when the string `"false"` (case-insensitive),
 *    the driver will not reject a server certificate that fails verification.
 *    This is useful for RDS instances presenting a CA the host trust store does
 *    not know, when a CA bundle is not supplied. Defaults to `true` (verify).
 *  - `DB_SSL_CA`: a PEM-encoded CA certificate (or bundle) used to verify the
 *    server certificate. When supplied, verification is performed against it.
 *
 * Any other value (including unset) leaves verification enabled.
 */
export const OPTIONAL_TLS_ENV_VARS = [
  'DB_SSL_REJECT_UNAUTHORIZED',
  'DB_SSL_CA',
] as const;

/** Raw env shape consulted for the optional TLS toggles. */
export type TlsEnvOptions = Partial<
  Record<(typeof OPTIONAL_TLS_ENV_VARS)[number], string | undefined>
>;

/**
 * The mandatory TLS options attached to every pool config.
 *
 * `pg` passes this through to Node's TLS layer. The presence of this object is
 * what makes the driver negotiate TLS; there is deliberately no branch that
 * omits it.
 */
export interface MandatoryTlsConfig {
  /**
   * Marks encryption as required. `pg` treats a truthy `ssl` as "use TLS"; the
   * explicit `require` flag documents intent and matches `pg`'s own option.
   */
  require: true;
  /**
   * Whether to reject a server certificate that fails verification. Defaults to
   * `true`. Configurable via `DB_SSL_REJECT_UNAUTHORIZED=false`, which relaxes
   * verification but does NOT disable encryption.
   */
  rejectUnauthorized: boolean;
  /** Optional CA certificate (PEM) supplied via `DB_SSL_CA`. */
  ca?: string;
}

/**
 * Resolve the mandatory TLS config from the optional TLS env toggles.
 *
 * Always returns a config with `require: true` — there is no input that yields
 * a plaintext (missing `ssl`) result. Only `rejectUnauthorized` and `ca` are
 * influenced by env.
 */
export function resolveTlsConfig(env: TlsEnvOptions = {}): MandatoryTlsConfig {
  // Verification is on by default; only an explicit "false" relaxes it.
  const rejectUnauthorized =
    (env.DB_SSL_REJECT_UNAUTHORIZED ?? '').trim().toLowerCase() !== 'false';

  const tls: MandatoryTlsConfig = {
    require: true,
    rejectUnauthorized,
  };

  const ca = env.DB_SSL_CA?.trim();
  if (ca) {
    tls.ca = ca;
  }

  return tls;
}

/** Options controlling how {@link poolConfigFromEnv} builds the config. */
export interface PoolConfigOptions {
  /** Optional TLS-tuning env (see {@link TlsEnvOptions}). */
  tlsEnv?: TlsEnvOptions;
  /**
   * Connection acquisition timeout in milliseconds handed to `pg`. Bounds how
   * long a single connection attempt waits before the pool errors, keeping the
   * startup connect check (Req 7.6) from hanging. Defaults to 30_000.
   */
  connectionTimeoutMs?: number;
}

/**
 * Build a `pg` PoolConfig from the validated environment.
 *
 * Maps the LibreSpeed-convention DB variables (DB_HOSTNAME/DB_PORT/DB_NAME/
 * DB_USERNAME/DB_PASSWORD) onto `pg`'s config and attaches the mandatory TLS
 * block. Pure: it reads only its arguments and returns a plain object, so the
 * env-to-config mapping and TLS enforcement are unit-testable without a live
 * database.
 *
 * @param env     The validated required-variable record from `validateEnv`.
 * @param options TLS env and connection timeout overrides.
 */
export function poolConfigFromEnv(
  env: ValidatedEnv,
  options: PoolConfigOptions = {},
): PoolConfig {
  const connectionTimeoutMs = options.connectionTimeoutMs ?? 30_000;

  return {
    host: env.DB_HOSTNAME,
    port: Number(env.DB_PORT),
    database: env.DB_NAME,
    user: env.DB_USERNAME,
    password: env.DB_PASSWORD,
    // TLS is mandatory and never omitted — no plaintext fallback (Req 9.4).
    ssl: resolveTlsConfig(options.tlsEnv),
    connectionTimeoutMillis: connectionTimeoutMs,
  };
}

/**
 * Create the TLS PostgreSQL connection pool from validated env.
 *
 * Thin wrapper over {@link poolConfigFromEnv} + `new Pool(...)` so callers get
 * a pool whose transport is guaranteed encrypted. The returned pool is owned by
 * the caller (the entrypoint), which is responsible for ending it on shutdown.
 *
 * @param env     The validated required-variable record from `validateEnv`.
 * @param options TLS env and connection timeout overrides.
 */
export function createPool(env: ValidatedEnv, options: PoolConfigOptions = {}): Pool {
  return new Pool(poolConfigFromEnv(env, options));
}

/**
 * Minimal surface {@link verifyConnection} needs from a pool, so tests can pass
 * a fake pool without a live database. `pg.Pool` satisfies this.
 */
export interface QueryablePool {
  query(sql: string): Promise<unknown>;
}

/** Error thrown when the startup connectivity check times out. */
export class ConnectionTimeoutError extends Error {
  constructor(public readonly timeoutMs: number) {
    super(
      `Results_Database connection could not be established within ${timeoutMs}ms`,
    );
    this.name = 'ConnectionTimeoutError';
  }
}

/**
 * Verify connectivity to the Results_Database by running a trivial query.
 *
 * Resolves once a connection is established and `SELECT 1` succeeds. Rejects if:
 *  - the query fails (e.g. TLS handshake failed, auth failed, host
 *    unreachable), propagating the underlying error; or
 *  - no result arrives within `timeoutMs` (default 30s), rejecting with a
 *    {@link ConnectionTimeoutError} (Req 7.6).
 *
 * The timeout is enforced independently of the pool's own connection timeout so
 * a hung handshake cannot exceed the 30s startup bound. The pending query is
 * not awaited after a timeout; the caller terminates startup regardless.
 *
 * @param pool      Anything with a `query` method (a `pg.Pool` in production).
 * @param timeoutMs Maximum time to wait for connectivity, in ms. Default 30000.
 */
export function verifyConnection(
  pool: QueryablePool,
  timeoutMs = 30_000,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new ConnectionTimeoutError(timeoutMs));
    }, timeoutMs);
    // Do not keep the event loop alive solely for this timer.
    if (typeof timer.unref === 'function') {
      timer.unref();
    }

    pool
      .query('SELECT 1')
      .then(() => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      })
      .catch((error: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      });
  });
}
