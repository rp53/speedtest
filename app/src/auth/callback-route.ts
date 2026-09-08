/**
 * `GET /auth/callback` + `POST /auth/logout` — token exchange, id_token
 * validation, and server-side session establishment (Task 8.2).
 *
 * Registered as a Fastify plugin. It completes the auth-code + PKCE flow begun
 * by `GET /auth/login` (Task 8.1) and manages the resulting session:
 *
 *  1. **Verify `state`** — recompute the HMAC over the returned `state` token
 *     ({@link verifyState}); a forged/tampered `state` is rejected (Req 5.1).
 *  2. **Consume the PKCE verifier** — single-use `consume(nonce)` on the shared
 *     {@link PkceStateStore}; a replayed/unknown `state` finds nothing.
 *  3. **Exchange the code** — via the injectable {@link TokenExchange} seam
 *     (POST to the Entra token endpoint with `code` + `code_verifier`).
 *  4. **Validate + extract** — decode the `id_token`, extract `User_Attributes`
 *     (UPN/email + display name) (Req 5.3).
 *  5. **Establish the session** — store tokens + attributes **server-side**
 *     ({@link SessionStore}) and set an `httpOnly`, `Secure`, `SameSite=Lax`
 *     cookie holding only the opaque session id (Req 5.3).
 *
 * `POST /auth/logout` destroys the server-side session and clears the cookie.
 *
 * Idle expiry (Req 5.7) is enforced by the {@link SessionStore} on read (see
 * {@link InMemorySessionStore}), and surfaced here via the shared `sessionStore`
 * decorator + the {@link readSession} helper so later routes (Task 9.1) can
 * resolve the current user from the cookie under the same expiry policy.
 *
 * Auth-failure and missing-attribute denial (Task 8.3, Req 5.4, 5.6): every
 * failure path establishes **no** session (no session cookie is set) and
 * surfaces a user-facing authentication error via {@link sendAuthError} — a
 * themed HTML error page for browsers, a `{ error }` body for API clients —
 * rather than a bare JSON `401`. Gated-view denial for downstream routes is
 * provided by the {@link requireAuth} guard.
 *
 * Requirements: 5.3, 5.4, 5.6, 5.7
 */

import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { EntraConfig } from './config.js';
import { verifyState } from './pkce.js';
import { InMemoryPkceStateStore, type PkceStateStore } from './state-store.js';
import {
  InMemorySessionStore,
  type SessionRecord,
  type SessionStore,
} from './session-store.js';
import { decodeIdTokenClaims, extractUserAttributes } from './id-token.js';
import { createFetchTokenExchange, type TokenExchange } from './token-exchange.js';
import { sendAuthError } from './auth-error.js';

/** Name of the cookie that carries the opaque server-side session id. */
export const SESSION_COOKIE_NAME = 'txst_sid';

/** Options for the callback-route plugin. */
export interface CallbackRouteOptions {
  /** Resolved Entra OIDC configuration (Req 5.10). */
  config: EntraConfig;
  /**
   * Secret used to verify the CSRF `state` token (Req 5.1). Must match the one
   * the login route signed with. Held server-side, never sent to the client.
   */
  stateSecret: string;
  /**
   * Shared server-side store of pending PKCE verifier + state entries. Defaults
   * to the instance decorated by the login route (`app.pkceStateStore`); a
   * fresh in-memory store is created only if none is present.
   */
  store?: PkceStateStore;
  /**
   * Server-side session store. Defaults to a new {@link InMemorySessionStore}.
   * Injectable so tests and later routes (Task 9.1) share one instance; also
   * decorated onto the app as `sessionStore`.
   */
  sessionStore?: SessionStore;
  /**
   * The token-exchange seam. Defaults to a `fetch`-based implementation bound
   * to `config`. Injectable so tests exercise the callback without live
   * network I/O.
   */
  tokenExchange?: TokenExchange;
  /**
   * Whether to mark the session cookie `Secure`. Defaults to `true` (Req 5.3);
   * tests may set `false` when injecting over plain HTTP.
   */
  secureCookie?: boolean;
}

/**
 * Resolve the current server-side session from a request's session cookie.
 *
 * Reads the opaque session id from {@link SESSION_COOKIE_NAME} and looks it up
 * in the store; the store enforces idle expiry on read (Req 5.7), so an
 * idled-out session resolves to `undefined`. Shared helper so later routes
 * (Task 9.1) resolve the authenticated user consistently.
 *
 * @returns The live {@link SessionRecord}, or `undefined` if unauthenticated
 *          or expired.
 */
export function readSession(
  request: FastifyRequest,
  store: SessionStore,
): SessionRecord | undefined {
  const sid = request.cookies?.[SESSION_COOKIE_NAME];
  if (sid === undefined || sid === '') {
    return undefined;
  }
  return store.get(sid);
}

/** Set the session-id cookie with the hardened attributes (Req 5.3). */
function setSessionCookie(reply: FastifyReply, sid: string, secure: boolean): void {
  reply.setCookie(SESSION_COOKIE_NAME, sid, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
  });
}

/**
 * Fastify plugin registering `GET /auth/callback` and `POST /auth/logout`.
 *
 * Decorates the instance with the shared {@link SessionStore} as `sessionStore`
 * so later routes can resolve the current user.
 */
export const callbackRoutePlugin: FastifyPluginAsync<CallbackRouteOptions> = async (
  app: FastifyInstance,
  opts: CallbackRouteOptions,
) => {
  const { config, stateSecret } = opts;
  const pkceStore: PkceStateStore =
    opts.store ??
    (app.hasDecorator('pkceStateStore') ? app.pkceStateStore : new InMemoryPkceStateStore());
  const sessionStore: SessionStore = opts.sessionStore ?? new InMemorySessionStore();
  const tokenExchange: TokenExchange =
    opts.tokenExchange ?? createFetchTokenExchange(config);
  const secureCookie = opts.secureCookie ?? true;

  if (!app.hasDecorator('sessionStore')) {
    app.decorate('sessionStore', sessionStore);
  }

  app.get('/auth/callback', async (request, reply) => {
    const query = request.query as Record<string, string | undefined>;
    const code = query.code;
    const stateToken = query.state;

    // 1. Verify the CSRF state signature (Req 5.1). No session is established
    //    on any failure path; a user-facing auth error is surfaced (Req 5.6).
    if (code === undefined || code === '' || stateToken === undefined || stateToken === '') {
      return sendAuthError(request, reply, 'invalid_request');
    }
    const nonce = verifyState(stateToken, stateSecret);
    if (nonce === null) {
      return sendAuthError(request, reply, 'invalid_state');
    }

    // 2. Consume the single-use PKCE entry keyed by the verified nonce.
    const entry = pkceStore.consume(nonce);
    if (entry === undefined) {
      return sendAuthError(request, reply, 'invalid_state');
    }

    // 3. Exchange the code for tokens via the injectable seam. A failed
    //    exchange is an auth failure: establish no session, show an auth error
    //    (Req 5.6).
    let tokens;
    try {
      tokens = await tokenExchange({ code, codeVerifier: entry.codeVerifier });
    } catch {
      return sendAuthError(request, reply, 'auth_failed');
    }

    // 4. Validate the id_token and extract User_Attributes (Req 5.3). Absent
    //    required attributes deny the session and show an auth error (Req 5.4).
    const claims = decodeIdTokenClaims(tokens.id_token);
    const user = extractUserAttributes(claims);
    if (user === null) {
      return sendAuthError(request, reply, 'missing_attributes');
    }

    // 5. Establish the server-side session; hand the browser only the sid.
    const sid = sessionStore.create({
      user,
      tokens: {
        idToken: tokens.id_token,
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
      },
    });
    setSessionCookie(reply, sid, secureCookie);

    return reply.redirect('/', 302);
  });

  app.post('/auth/logout', async (request, reply) => {
    const sid = request.cookies?.[SESSION_COOKIE_NAME];
    if (sid !== undefined && sid !== '') {
      sessionStore.destroy(sid);
    }
    reply.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    return reply.code(204).send();
  });
};

export default callbackRoutePlugin;

declare module 'fastify' {
  interface FastifyInstance {
    /** Shared server-side session store (Task 8.2); resolves the current user. */
    sessionStore: SessionStore;
  }
}
