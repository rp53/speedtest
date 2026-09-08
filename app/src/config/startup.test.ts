import { describe, it, expect, vi } from 'vitest';
import { assertEnvOrExit, type StartupLogger } from './startup.js';
import { REQUIRED_ENV_VARS, type EnvMap } from './index.js';

/** Build a fully-valid env map (every required var present and non-empty). */
function validEnv(): EnvMap {
  const env: EnvMap = {};
  for (const key of REQUIRED_ENV_VARS) {
    env[key] = `value-for-${key}`;
  }
  return env;
}

function makeLogger(): { logger: StartupLogger; messages: string[] } {
  const messages: string[] = [];
  return {
    messages,
    logger: { error: (msg: string) => messages.push(msg) },
  };
}

describe('assertEnvOrExit', () => {
  it('returns ok with the validated env when every required variable is set', () => {
    const { logger, messages } = makeLogger();

    const result = assertEnvOrExit(validEnv(), logger);

    expect(result.ok).toBe(true);
    if (result.ok) {
      for (const key of REQUIRED_ENV_VARS) {
        expect(result.env[key]).toBe(`value-for-${key}`);
      }
    }
    // Success path logs nothing.
    expect(messages).toHaveLength(0);
  });

  it('reports failure and logs each missing/empty required variable by name', () => {
    const env = validEnv();
    delete env.DB_PASSWORD; // absent
    env.ENTRA_CLIENT_ID = ''; // empty
    env.AUTH_REQUIRED = '   '; // whitespace-only

    const { logger, messages } = makeLogger();
    const result = assertEnvOrExit(env, logger);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(new Set(result.missing)).toEqual(
        new Set(['DB_PASSWORD', 'ENTRA_CLIENT_ID', 'AUTH_REQUIRED']),
      );
    }

    // A line naming each missing variable must be present.
    for (const name of ['DB_PASSWORD', 'ENTRA_CLIENT_ID', 'AUTH_REQUIRED']) {
      expect(messages.some((m) => m.includes(name))).toBe(true);
    }
  });

  it('never echoes secret values in the logs (logs names only)', () => {
    const env = validEnv();
    // Set secrets to distinctive values, then make them "empty" so they are
    // reported as missing — the reported name must appear but never any value.
    const secretValue = 'super-secret-DB-password-12345';
    env.DB_PASSWORD = ''; // triggers reporting by name
    env.ENTRA_CLIENT_ID = ''; // triggers reporting by name
    // A present secret whose value must never be logged.
    env.DB_USERNAME = secretValue;

    const { logger, messages } = makeLogger();
    assertEnvOrExit(env, logger);

    const joined = messages.join('\n');
    // The distinctive secret value must not appear anywhere in the logs.
    expect(joined).not.toContain(secretValue);
    // Names, however, are expected.
    expect(joined).toContain('DB_PASSWORD');
    expect(joined).toContain('ENTRA_CLIENT_ID');
  });

  it('invokes the logger error channel once per missing var plus a summary', () => {
    const env = validEnv();
    env.DB_HOSTNAME = '';
    env.DB_PORT = '';

    const errorSpy = vi.fn();
    assertEnvOrExit(env, { error: errorSpy });

    // 1 summary line + 1 line per missing var.
    expect(errorSpy).toHaveBeenCalledTimes(3);
  });
});
