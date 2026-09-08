/**
 * `GET /auth/login` — OIDC auth-code + PKCE login initiation (Task 8.1).
 *
 * Registered as a Fastify plugin. On each request it:
 *  1. generates a PKCE `code_verifier` and derives its S256 `code_challenge`;
 *  2. generates a random `state` nonce and signs it (HMAC) for CSRF protection
 *     (Req 5.1);
 *  3. persists `{ codeVerifier, state }` server-side in a short-lived,
 *     single-use store keyed by the raw state nonce, so the callback (Task 8.2)
 *     can retrieve the verifier — the verifier is never sent to the browser;
 *  4. builds the Entra v2.0 authorize URL and issues a `302` redirect to it.
 *
 * The handler performs only in-memory crypto and a map write before redirecting,
 * so the redirect is issued well within the 2s bound (Req 5.2).
 *
 * This plugin owns the login-initiation half of the flow only; token exchange,
 * `id_token` validation, and session establishment are Task 8.2 (they consume
 * the same {@link PkceStateStore}).
 *
 * Requirements: 5.1, 5.2, 5.10
 */

import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import type { EntraConfig } from './config.js';
import {
  deriveCodeChallenge,
  generateCodeVerifier,
  generateState,
  signState,
} from './pkce.js';
import { buildAuthorizeUrl } from './authorize-url.js';
import {
  InMemoryPkceStateStore,
  type PkceStateStore,
} from './state-store.js';

/** Options for the login-route plugin. */
export interface LoginRouteOptions {
  /** Resolved Entra OIDC configuration (Req 5.10). */
  config: EntraConfig;
  /**
   * Secret used to sign the CSRF `state` token (Req 5.1). Held server-side and
   * never sent to the client.
   */
  stateSecret: string;
  /**
   * Server-side store for the pending PKCE verifier + state. Defaults to a
   * TTL-bounded in-memory store; the callback (Task 8.2) consumes the same
   * store instance. Injectable so tests and the callback share one store.
   */
  store?: PkceStateStore;
}

/**
 * Fastify plugin registering `GET /auth/login`.
 *
 * Decorates the instance with the shared {@link PkceStateStore} (as
 * `pkceStateStore`) so the callback route can consume the entries this route
 * saves.
 */
export const loginRoutePlugin: FastifyPluginAsync<LoginRouteOptions> = async (
  app: FastifyInstance,
  opts: LoginRouteOptions,
) => {
  const { config, stateSecret } = opts;
  const store = opts.store ?? new InMemoryPkceStateStore();

  // Expose the store so the callback route (Task 8.2) can consume saved entries.
  if (!app.hasDecorator('pkceStateStore')) {
    app.decorate('pkceStateStore', store);
  }

  app.get('/auth/login', async (_request, reply) => {
    // 1. PKCE: fresh verifier + derived S256 challenge.
    const codeVerifier = generateCodeVerifier();
    const codeChallenge = deriveCodeChallenge(codeVerifier);

    // 2. CSRF: random nonce, signed for the round trip.
    const stateNonce = generateState();
    const signedState = signState(stateNonce, stateSecret);

    // 3. Persist verifier + state server-side (single-use), keyed by the raw
    //    nonce. The verifier never leaves the server.
    store.save(stateNonce, { codeVerifier, createdAt: Date.now() });

    // 4. Build the authorize URL and redirect (302).
    const authorizeUrl = buildAuthorizeUrl({
      tenantId: config.tenantId,
      clientId: config.clientId,
      redirectUri: config.redirectUri,
      codeChallenge,
      state: signedState,
    });

    return reply.redirect(authorizeUrl, 302);
  });
};

export default loginRoutePlugin;

declare module 'fastify' {
  interface FastifyInstance {
    /** Shared server-side store of pending PKCE verifier + state entries. */
    pkceStateStore: PkceStateStore;
  }
}
