/**
 * Auth module.
 *
 * Owns Entra OIDC (auth-code + PKCE) login/callback/logout, server-side
 * sessions, session-expiry, and test-start gating (Tasks 7, 8).
 *
 * Task 7.1 contributes the pure session/auth-mode decision functions, exported
 * here from `./session`. Task 8.1 contributes the login-initiation route and
 * its PKCE/state/authorize-URL building blocks.
 */

export {
  SESSION_IDLE_TIMEOUT_MS,
  isSessionExpired,
  canStartTest,
} from './session.js';

// Task 8.1 — Entra config resolution (Req 5.10).
export {
  isEntraConfigPresent,
  parseAuthMode,
  resolveEntraConfig,
  type EntraEnv,
  type EntraConfig,
} from './config.js';

// Task 8.1 — PKCE + CSRF-state helpers (Req 5.1).
export {
  CODE_VERIFIER_MIN_LENGTH,
  CODE_VERIFIER_MAX_LENGTH,
  generateCodeVerifier,
  deriveCodeChallenge,
  generateState,
  signState,
  verifyState,
} from './pkce.js';

// Task 8.1 — Entra authorize-URL construction (Req 5.1).
export {
  ENTRA_LOGIN_HOST,
  ENTRA_DEFAULT_SCOPE,
  buildAuthorizeUrl,
  type AuthorizeUrlParams,
} from './authorize-url.js';

// Task 8.1 — short-lived server-side PKCE/state store (Req 5.1).
export {
  DEFAULT_PKCE_STATE_TTL_MS,
  InMemoryPkceStateStore,
  type PkceStateStore,
  type PkceStateEntry,
} from './state-store.js';

// Task 8.1 — the `GET /auth/login` Fastify plugin (Req 5.1, 5.2, 5.10).
export {
  loginRoutePlugin,
  type LoginRouteOptions,
} from './login-route.js';

// Task 8.2 — server-side session store with idle-expiry on read (Req 5.3, 5.7).
export {
  InMemorySessionStore,
  type SessionStore,
  type SessionRecord,
  type NewSession,
} from './session-store.js';

// Task 8.2 — id_token claim decode + User_Attributes extraction (Req 5.3).
export {
  decodeIdTokenClaims,
  extractUserAttributes,
  type IdTokenClaims,
} from './id-token.js';

// Task 8.2 — injectable Entra token-exchange seam (Req 5.3).
export {
  tokenEndpoint,
  createFetchTokenExchange,
  type TokenExchange,
  type TokenExchangeParams,
  type TokenResponse,
  type FetchLike,
} from './token-exchange.js';

// Task 8.2 — `GET /auth/callback` + `POST /auth/logout` plugin (Req 5.3, 5.7).
export {
  callbackRoutePlugin,
  readSession,
  SESSION_COOKIE_NAME,
  type CallbackRouteOptions,
} from './callback-route.js';

// Task 8.3 — user-facing auth-error surface for denial paths (Req 5.4, 5.6).
export {
  renderAuthErrorPage,
  sendAuthError,
  type AuthErrorReason,
} from './auth-error.js';

// Task 8.3 — gating guard denying gated views without a valid session (Req 5.6).
export {
  requireAuth,
  type RequireAuthOptions,
} from './require-auth.js';
