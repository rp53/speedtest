/**
 * Entra OIDC configuration resolution (Task 8.1).
 *
 * Reads the Auth_Provider settings from the environment (Req 5.10):
 *  - `ENTRA_CLIENT_ID`     — the Entra application (client) id.
 *  - `ENTRA_TENANT_ID`     — the Entra directory (tenant) id.
 *  - `ENTRA_REDIRECT_URI`  — the redirect URI registered for `GET /auth/callback`.
 *  - `AUTH_REQUIRED`       — the authentication-required setting ("true"/"false").
 *
 * These variables are part of the required-variable schema validated at startup
 * (see `config/index.ts` — `REQUIRED_ENV_VARS`), so by the time the auth plugin
 * is registered they are guaranteed present and non-empty. This module turns the
 * raw strings into a typed {@link EntraConfig} object and exposes a guard,
 * {@link isEntraConfigPresent}, so `buildApp` can register the login route only
 * when the Entra configuration is available.
 *
 * See design.md:
 *  - "4. Entra OAuth / OIDC flow" — Config (Req 5.10, 5.11)
 *
 * Requirements: 5.10
 */

import type { AuthMode } from '../types.js';

/** The raw environment slice this module reads. Modeled after `process.env`. */
export interface EntraEnv {
  ENTRA_CLIENT_ID?: string | undefined;
  ENTRA_TENANT_ID?: string | undefined;
  ENTRA_REDIRECT_URI?: string | undefined;
  AUTH_REQUIRED?: string | undefined;
}

/**
 * Resolved, typed Entra OIDC configuration consumed by the login route
 * (Task 8.1) and, later, the callback (Task 8.2).
 */
export interface EntraConfig {
  /** Entra application (client) id. */
  clientId: string;
  /** Entra directory (tenant) id. */
  tenantId: string;
  /** Redirect URI registered for the OAuth callback. */
  redirectUri: string;
  /** Whether authentication is required (Req 5.8) or optional (Req 5.9). */
  authMode: AuthMode;
}

/** Returns `true` iff a raw env value is present and non-empty (whitespace-only counts as empty). */
function isPresent(value: string | undefined): value is string {
  return value !== undefined && value.trim() !== '';
}

/**
 * Returns `true` iff the four Entra variables are all present and non-empty.
 *
 * `buildApp` uses this to guard registration of the login route so the route is
 * wired only when the Entra configuration is available (matching the task's
 * "guard so it only registers when Entra config present" requirement). Startup
 * env validation (Task 2.3) independently enforces presence for fail-fast boot;
 * this guard keeps the plugin self-contained and testable in isolation.
 */
export function isEntraConfigPresent(env: EntraEnv): boolean {
  return (
    isPresent(env.ENTRA_CLIENT_ID) &&
    isPresent(env.ENTRA_TENANT_ID) &&
    isPresent(env.ENTRA_REDIRECT_URI) &&
    isPresent(env.AUTH_REQUIRED)
  );
}

/**
 * Interpret the `AUTH_REQUIRED` string as an {@link AuthMode}.
 *
 * Accepts case-insensitive "true"/"false" (and treats "1"/"0" as true/false),
 * defaulting to `'required'` for any other value so an ambiguous configuration
 * fails safe toward requiring authentication (Req 5.8).
 */
export function parseAuthMode(raw: string): AuthMode {
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'false' || normalized === '0' || normalized === 'no') {
    return 'optional';
  }
  return 'required';
}

/**
 * Resolve the typed {@link EntraConfig} from the environment.
 *
 * Throws if a required Entra variable is missing/empty. Callers that want to
 * avoid the throw should gate on {@link isEntraConfigPresent} first (as
 * `buildApp` does).
 */
export function resolveEntraConfig(env: EntraEnv): EntraConfig {
  if (!isEntraConfigPresent(env)) {
    throw new Error(
      'Entra configuration is incomplete: ENTRA_CLIENT_ID, ENTRA_TENANT_ID, ' +
        'ENTRA_REDIRECT_URI, and AUTH_REQUIRED must all be present and non-empty.',
    );
  }
  return {
    clientId: (env.ENTRA_CLIENT_ID as string).trim(),
    tenantId: (env.ENTRA_TENANT_ID as string).trim(),
    redirectUri: (env.ENTRA_REDIRECT_URI as string).trim(),
    authMode: parseAuthMode(env.AUTH_REQUIRED as string),
  };
}
