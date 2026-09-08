/**
 * `requireAuth` — a gating guard for views/routes behind authentication
 * (Task 8.3).
 *
 * Req 5.6 requires that on auth failure (or absence of a valid session) the
 * Portal **deny access to any views gated behind authentication**. This module
 * provides a reusable Fastify `preHandler` that gated routes (e.g. the results
 * submission route, Task 9.1) attach so they consistently enforce that denial.
 *
 * The guard resolves the current session via {@link readSession} against the
 * shared {@link SessionStore} (which enforces idle expiry on read — Req 5.7).
 * When there is **no valid session** it denies the request and short-circuits
 * the route handler:
 *
 *  - a browser navigation (HTML) is redirected to `GET /auth/login` so the user
 *    can sign in;
 *  - an API/JSON client receives a `401 { error: 'authentication_required' }`
 *    via {@link sendAuthError}.
 *
 * When a valid session exists the guard attaches it to `request.session` (a
 * typed decoration) so the downstream handler can read the authenticated
 * `User_Attributes` without re-reading the cookie, and calls no reply method so
 * the request proceeds.
 *
 * Requirements: 5.6
 */

import type {
  FastifyReply,
  FastifyRequest,
  preHandlerHookHandler,
} from 'fastify';
import { readSession } from './callback-route.js';
import type { SessionRecord, SessionStore } from './session-store.js';
import { sendAuthError } from './auth-error.js';

/** Options controlling how {@link requireAuth} denies unauthenticated requests. */
export interface RequireAuthOptions {
  /**
   * The session store used to resolve the current session. Typically the shared
   * instance decorated onto the app as `sessionStore` (Task 8.2).
   */
  sessionStore: SessionStore;
  /**
   * Path to redirect browser navigations to when unauthenticated. Defaults to
   * `/auth/login`. API/JSON clients always receive a JSON `401` instead.
   */
  loginPath?: string;
}

/**
 * Return `true` when the client is a browser navigation preferring HTML, so an
 * unauthenticated gated request is redirected to sign-in rather than answered
 * with JSON.
 */
function prefersHtml(request: FastifyRequest): boolean {
  const accept = request.headers.accept;
  return typeof accept === 'string' && accept.indexOf('text/html') !== -1;
}

/**
 * Build a `preHandler` hook that denies access to gated routes when there is no
 * valid authenticated session (Req 5.6).
 *
 * Attach to any route (or route group) that must be gated:
 *
 * ```ts
 * const guard = requireAuth({ sessionStore: app.sessionStore });
 * app.get('/gated', { preHandler: guard }, handler);
 * ```
 *
 * On a valid session the guard sets `request.session` and returns without
 * touching `reply`, letting the handler run. On no/expired session it either
 * redirects (HTML) or sends `401 { error: 'authentication_required' }` (JSON),
 * which halts the request before the handler executes.
 *
 * @param opts Guard options (session store + optional login path).
 * @returns A Fastify `preHandler` hook.
 */
export function requireAuth(opts: RequireAuthOptions): preHandlerHookHandler {
  const { sessionStore } = opts;
  const loginPath = opts.loginPath ?? '/auth/login';

  return async function requireAuthPreHandler(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    const session = readSession(request, sessionStore);
    if (session !== undefined) {
      // Valid session: expose it to the downstream handler and proceed.
      request.session = session;
      return;
    }
    // No valid session: deny the gated view (Req 5.6).
    if (prefersHtml(request)) {
      await reply.redirect(loginPath, 302);
      return;
    }
    await sendAuthError(request, reply, 'authentication_required');
  };
}

declare module 'fastify' {
  interface FastifyRequest {
    /**
     * The authenticated session, attached by {@link requireAuth} on gated
     * routes. `undefined` on ungated routes or before the guard runs.
     */
    session?: SessionRecord;
  }
}
