import { describe, it, expect, vi } from 'vitest';
import type { RequiredEnvVar } from '../config/index.js';
import {
  resolveTlsConfig,
  poolConfigFromEnv,
  verifyConnection,
  ConnectionTimeoutError,
  type QueryablePool,
} from './pool.js';

/** A complete, valid validated-env record for the config-mapping tests. */
function makeEnv(
  overrides: Partial<Record<RequiredEnvVar, string>> = {},
): Record<RequiredEnvVar, string> {
  return {
    DB_HOSTNAME: 'db.example.rds.amazonaws.com',
    DB_PORT: '5432',
    DB_NAME: 'speedtest',
    DB_USERNAME: 'app_runtime',
    DB_PASSWORD: 'super-secret',
    ENTRA_CLIENT_ID: 'client',
    ENTRA_TENANT_ID: 'tenant',
    ENTRA_REDIRECT_URI: 'https://portal/auth/callback',
    AUTH_REQUIRED: 'false',
    ...overrides,
  };
}

describe('resolveTlsConfig', () => {
  it('always requires TLS with verification on by default', () => {
    const tls = resolveTlsConfig({});
    expect(tls.require).toBe(true);
    expect(tls.rejectUnauthorized).toBe(true);
    expect(tls.ca).toBeUndefined();
  });

  it('relaxes certificate verification only for an explicit "false"', () => {
    expect(resolveTlsConfig({ DB_SSL_REJECT_UNAUTHORIZED: 'false' }).rejectUnauthorized).toBe(
      false,
    );
    expect(resolveTlsConfig({ DB_SSL_REJECT_UNAUTHORIZED: 'FALSE' }).rejectUnauthorized).toBe(
      false,
    );
    // Any other value keeps verification on.
    expect(resolveTlsConfig({ DB_SSL_REJECT_UNAUTHORIZED: 'true' }).rejectUnauthorized).toBe(
      true,
    );
    expect(resolveTlsConfig({ DB_SSL_REJECT_UNAUTHORIZED: 'yes' }).rejectUnauthorized).toBe(
      true,
    );
  });

  it('never disables TLS even when verification is relaxed', () => {
    const tls = resolveTlsConfig({ DB_SSL_REJECT_UNAUTHORIZED: 'false' });
    // require stays true — there is no plaintext path.
    expect(tls.require).toBe(true);
  });

  it('attaches a supplied CA certificate', () => {
    const ca = '-----BEGIN CERTIFICATE-----\nMIIB...\n-----END CERTIFICATE-----';
    expect(resolveTlsConfig({ DB_SSL_CA: ca }).ca).toBe(ca);
  });
});

describe('poolConfigFromEnv', () => {
  it('maps the LibreSpeed-convention env vars onto pg config', () => {
    const cfg = poolConfigFromEnv(makeEnv());
    expect(cfg.host).toBe('db.example.rds.amazonaws.com');
    expect(cfg.port).toBe(5432);
    expect(cfg.database).toBe('speedtest');
    expect(cfg.user).toBe('app_runtime');
    expect(cfg.password).toBe('super-secret');
  });

  it('coerces DB_PORT to a number', () => {
    const cfg = poolConfigFromEnv(makeEnv({ DB_PORT: '6543' }));
    expect(cfg.port).toBe(6543);
    expect(typeof cfg.port).toBe('number');
  });

  it('always attaches a mandatory TLS ssl block (no plaintext fallback)', () => {
    const cfg = poolConfigFromEnv(makeEnv());
    expect(cfg.ssl).toBeTruthy();
    expect(cfg.ssl).toMatchObject({ require: true, rejectUnauthorized: true });
  });

  it('enforces TLS even when verification is relaxed via env', () => {
    const cfg = poolConfigFromEnv(makeEnv(), {
      tlsEnv: { DB_SSL_REJECT_UNAUTHORIZED: 'false' },
    });
    expect(cfg.ssl).toMatchObject({ require: true, rejectUnauthorized: false });
  });

  it('applies the default 30s connection timeout and honors overrides', () => {
    expect(poolConfigFromEnv(makeEnv()).connectionTimeoutMillis).toBe(30_000);
    expect(
      poolConfigFromEnv(makeEnv(), { connectionTimeoutMs: 5_000 }).connectionTimeoutMillis,
    ).toBe(5_000);
  });
});

describe('verifyConnection', () => {
  it('resolves when the trivial query succeeds', async () => {
    const pool: QueryablePool = {
      query: vi.fn().mockResolvedValue({ rows: [{ '?column?': 1 }] }),
    };
    await expect(verifyConnection(pool, 1_000)).resolves.toBeUndefined();
    expect(pool.query).toHaveBeenCalledWith('SELECT 1');
  });

  it('rejects with the underlying error when the query fails', async () => {
    const boom = new Error('TLS handshake failed');
    const pool: QueryablePool = {
      query: vi.fn().mockRejectedValue(boom),
    };
    await expect(verifyConnection(pool, 1_000)).rejects.toBe(boom);
  });

  it('rejects with ConnectionTimeoutError when no result arrives in time', async () => {
    vi.useFakeTimers();
    try {
      // A query that never settles.
      const pool: QueryablePool = {
        query: vi.fn().mockReturnValue(new Promise<never>(() => {})),
      };
      const promise = verifyConnection(pool, 30_000);
      // Attach a rejection handler before advancing timers.
      const assertion = expect(promise).rejects.toBeInstanceOf(ConnectionTimeoutError);
      await vi.advanceTimersByTimeAsync(30_000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports the configured timeout on the timeout error', async () => {
    vi.useFakeTimers();
    try {
      const pool: QueryablePool = {
        query: vi.fn().mockReturnValue(new Promise<never>(() => {})),
      };
      const promise = verifyConnection(pool, 30_000);
      const assertion = promise.catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(30_000);
      const err = (await assertion) as ConnectionTimeoutError;
      expect(err).toBeInstanceOf(ConnectionTimeoutError);
      expect(err.timeoutMs).toBe(30_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not reject after a successful resolution (timer is cleared)', async () => {
    vi.useFakeTimers();
    try {
      const pool: QueryablePool = {
        query: vi.fn().mockResolvedValue({ rows: [] }),
      };
      await verifyConnection(pool, 30_000);
      // Advancing past the timeout must not produce a late rejection.
      await vi.advanceTimersByTimeAsync(60_000);
    } finally {
      vi.useRealTimers();
    }
  });
});
