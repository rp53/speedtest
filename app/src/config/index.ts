/**
 * Configuration module.
 *
 * Owns the environment schema and the `validateEnv` pure function (Task 2.1).
 * Fail-fast startup wiring (Task 2.3) and the property test (Task 2.2) consume
 * this module.
 *
 * See design.md:
 *  - "4. Entra OAuth / OIDC flow" — Config (Req 5.10, 5.11)
 *  - "6. Branding / Theming mechanism" — branding env vars
 *  - "7. Retention & privacy operations" — RETENTION_DAYS, REDACT_IP_ADDRESSES
 *  - Property 18 — startup env validation names every missing required variable
 *
 * Requirements: 5.10, 5.11, 7.3, 7.5
 */

/**
 * Required environment variables. The service MUST NOT start unless every one
 * of these is present and non-empty (Req 5.11, 7.5, Property 18).
 *
 * Grouped by concern:
 *  - Results_Database connection parameters (Req 3.7, 7.3). Names follow the
 *    LibreSpeed convention already used by the reused measurement stack
 *    (DB_HOSTNAME / DB_PORT / DB_NAME / DB_USERNAME / DB_PASSWORD).
 *  - Entra OIDC config (Req 5.10): ENTRA_CLIENT_ID, ENTRA_TENANT_ID,
 *    ENTRA_REDIRECT_URI, and the auth-required setting AUTH_REQUIRED.
 *
 * Order is significant only for stable, human-readable logging; membership is
 * what determines validation (see `validateEnv`).
 */
export const REQUIRED_ENV_VARS = [
  // Results_Database connection parameters (Req 3.7, 7.3)
  'DB_HOSTNAME',
  'DB_PORT',
  'DB_NAME',
  'DB_USERNAME',
  'DB_PASSWORD',
  // Entra OIDC / auth configuration (Req 5.10)
  'ENTRA_CLIENT_ID',
  'ENTRA_TENANT_ID',
  'ENTRA_REDIRECT_URI',
  'AUTH_REQUIRED',
] as const;

/**
 * Optional environment variables. Absence or emptiness of any of these does
 * NOT fail startup; each has a documented default applied by its owning module
 * (branding resolution — Task 12; retention — Task 17; privacy — Task 4;
 * ticket validation — Task 4).
 *
 *  - Branding (Req 8.1, 8.2, 8.8): APP_NAME (<=60 chars), APP_LOGO_URL, and the
 *    color palette roles.
 *  - RETENTION_DAYS (Req 9.5): retention window in days; retention job runs only
 *    when configured.
 *  - REDACT_IP_ADDRESSES (Req 9.3): when "true", IP/ISP/log fields are scrubbed.
 *  - TICKET_PATTERN (Req 2.7): regex the Ticket_Number must match; when unset,
 *    any ticket is accepted.
 */
export const OPTIONAL_ENV_VARS = [
  // Branding_Configuration (Req 8)
  'APP_NAME',
  'APP_LOGO_URL',
  'THEME_PRIMARY',
  'THEME_ACCENT',
  'THEME_SURFACE_950',
  'THEME_SURFACE_PANEL',
  'THEME_TEXT_PRIMARY',
  'THEME_TEXT_SECONDARY',
  // Privacy & retention (Req 9)
  'RETENTION_DAYS',
  'REDACT_IP_ADDRESSES',
  // Validation (Req 2.7)
  'TICKET_PATTERN',
] as const;

/** A required environment variable name. */
export type RequiredEnvVar = (typeof REQUIRED_ENV_VARS)[number];

/** An optional environment variable name. */
export type OptionalEnvVar = (typeof OPTIONAL_ENV_VARS)[number];

/**
 * The raw environment map passed to `validateEnv`. Modeled after
 * `process.env`: keys map to strings, or `undefined` when the variable is
 * absent from the environment.
 */
export type EnvMap = Record<string, string | undefined>;

/**
 * Result of a successful validation. Callers read `env` for the validated
 * required variables (guaranteed present and non-empty).
 */
export interface ValidateEnvSuccess {
  ok: true;
  /**
   * The validated required variables. Every key is present with a non-empty
   * string value.
   */
  env: Record<RequiredEnvVar, string>;
}

/**
 * Result of a failed validation. `missing` is exactly the set of required
 * variables that were absent or empty (Property 18). It is non-empty whenever
 * `ok` is `false`.
 */
export interface ValidateEnvFailure {
  ok: false;
  /**
   * The names of every required variable that is absent or empty, in the stable
   * order of `REQUIRED_ENV_VARS`. This is exactly the missing/empty set — no
   * more, no less — so the caller can log each by name (Req 5.11, 7.5).
   */
  missing: RequiredEnvVar[];
}

/**
 * Discriminated union so callers can distinguish success from failure on the
 * `ok` flag and, on failure, read the exact set of missing/empty required
 * variable names (Property 18 asserts this equality).
 */
export type ValidateEnvResult = ValidateEnvSuccess | ValidateEnvFailure;

/**
 * Returns `true` iff a raw env value counts as "present and non-empty".
 *
 * A value is considered empty when it is `undefined` or the empty string.
 * Whitespace-only values are treated as empty as well, so a variable set to
 * `"   "` does not silently pass as configured.
 */
function isPresentNonEmpty(value: string | undefined): value is string {
  return value !== undefined && value.trim() !== '';
}

/**
 * Validate a raw environment map against the required-variable schema.
 *
 * Pure function: it reads only its `env` argument and returns a value; it does
 * not touch `process.env`, log, or throw. Startup wiring (Task 2.3) is
 * responsible for logging and terminating.
 *
 * Semantics (Property 18):
 *  - Success iff EVERY required variable is present and non-empty.
 *  - On failure, `missing` equals EXACTLY the set of required variables that
 *    are absent or empty.
 *
 * Optional variables are ignored here; their defaults are applied by their
 * owning modules.
 */
export function validateEnv(env: EnvMap): ValidateEnvResult {
  const missing: RequiredEnvVar[] = [];

  for (const key of REQUIRED_ENV_VARS) {
    if (!isPresentNonEmpty(env[key])) {
      missing.push(key);
    }
  }

  if (missing.length > 0) {
    return { ok: false, missing };
  }

  // Every required variable is present and non-empty. Build the typed,
  // narrowed record of validated values.
  const validated = {} as Record<RequiredEnvVar, string>;
  for (const key of REQUIRED_ENV_VARS) {
    // Safe: the loop above proved each required key is present and non-empty.
    validated[key] = env[key] as string;
  }

  return { ok: true, env: validated };
}
