import { describe, it, expect, afterEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { InMemoryPkceStateStore } from './state-store.js';
import { InMemorySessionStore } from './session-store.js';
import { SESSION_COOKIE_NAME } from './callback-route.js';
import { requireAuth } from './require-auth.js';
import type { TokenExchange } from './token-exchange.js';

/**
 * Task 8.4 — focused edge-case unit tests for the auth callback, asserting the
 * two acceptance criteria end-to-end (Req 5.4, 5.6).
 *
 * Unlike `callback-route.test.ts` (which checks the callback's denial response
 * in isolation), these tests build the app with a shared `sessionStore` AND
 * mount a route gated by {@link requireAuth} on the *same* instance, so we can
 * prove the full contract: a failed authentication establishes no session AND a
 * subsequent request to a gated view by that same (still unauthenticated)
 * client is denied.
 *
 *  - Req 5.4: an id_token missing the required User_Attributes denies the
 *    session (no session cookie set, auth error surfaced), and the client
 *    remains unable to reach a gated view.
 *  - Req 5.6: a token-exchange failure establishes no session, surfaces an auth
 *    error, and the gated view is denied for that unauthenticated client.
 *
 * Requirements: 5.4, 5.6
 */

const ENTRA_ENV = {
  ENTRA_CLIENT_ID: 'client-xyz',
  ENTRA_TENANT_ID: 'tenant-abc',
  ENTRA_REDIRECT_URI: 'https://portal.example.edu/auth/callback',
  AUTH_REQUIRED: 'true',
};

const STATE_SECRET = 'edge-test-state-secret-abcdefghijklmnop';

const GATED_PATH = '/gated-edge';

/** Build a stub JWS-shaped id_token from claims (unsigned; parsed, not verified). */
function stubIdToken(claims: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${header}.${payload}.`;
}

/** A token exchange that always returns the given id_token. */
function stubExchange(idToken: string): TokenExchange {
  return async () => ({ id_token: idToken, access_token: 'at', refresh_token: 'rt' });
}

/** A token exchange that always fails, simulating an Auth_Provider error. */
const failingExchange: TokenExchange = async () => {
  throw new Error('token endpoint rejected the exchange');
};

/**
 * Build the app with a shared session store and a route gated by `requireAuth`
 * mounted on the same instance. Returns both so tests can assert session state
 * and drive the gated route.
 */
async function buildGatedApp(tokenExchange: TokenExchange): Promise<FastifyInstance> {
  const pkceStateStore = new InMemoryPkceStateStore();
  const sessionStore = new InMemorySessionStore();

  const app = await buildApp({
    env: ENTRA_ENV,
    stateSecret: STATE_SECRET,
    pkceStateStore,
    sessionStore,
    tokenExchange,
    secureCookie: false,
  });

  // Mount a gated view on the same instance, using the shared session store the
  // callback route populates, so denial is proven against the real session.
  const guard = requireAuth({ sessionStore });
  app.get(GATED_PATH, { preHandler: guard }, async (request) => ({
    ok: true,
    upn: request.session?.user.upn ?? null,
  }));
  await app.ready();

  return app;
}

/** Run GET /auth/login and return the signed state parameter it issued. */
async function initiateLogin(app: FastifyInstance): Promise<string> {
  const res = await app.inject({ method: 'GET', url: '/auth/login' });
  const location = res.headers.location as string;
  const state = new URL(location).searchParams.get('state');
  if (!state) throw new Error('login did not issue a state');
  return state;
}

describe('auth callback edge cases (Task 8.4)', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  // Req 5.4: id_token missing required User_Attributes -> session denied.
  it('missing required attributes denies the session and leaves gated views inaccessible (Req 5.4)', async () => {
    // id_token has a display name but no UPN/email claim -> extraction fails.
    app = await buildGatedApp(stubExchange(stubIdToken({ name: 'No UPN Here' })));

    const state = await initiateLogin(app);
    const cb = await app.inject({
      method: 'GET',
      url: `/auth/callback?code=auth-code-1&state=${encodeURIComponent(state)}`,
    });

    // Session denied: auth error, and critically NO session cookie is set.
    expect(cb.statusCode).toBe(401);
    expect(cb.headers['set-cookie']).toBeUndefined();
    expect(cb.json()).toEqual({ error: 'missing_attributes' });

    // The still-unauthenticated client cannot reach a gated view (API client).
    const gated = await app.inject({ method: 'GET', url: GATED_PATH });
    expect(gated.statusCode).toBe(401);
    expect(gated.json()).toEqual({ error: 'authentication_required' });
  });

  // Req 5.4 (browser variant): missing attributes also denies a gated
  // navigation, redirecting the browser to sign-in rather than serving it.
  it('missing attributes redirects a browser gated navigation to sign-in (Req 5.4)', async () => {
    app = await buildGatedApp(stubExchange(stubIdToken({ name: 'No UPN Here' })));

    const state = await initiateLogin(app);
    await app.inject({
      method: 'GET',
      url: `/auth/callback?code=auth-code-2&state=${encodeURIComponent(state)}`,
    });

    const gated = await app.inject({
      method: 'GET',
      url: GATED_PATH,
      headers: { accept: 'text/html' },
    });
    expect(gated.statusCode).toBe(302);
    expect(gated.headers.location).toBe('/auth/login');
  });

  // Req 5.6: token-exchange failure -> no session, gated views denied.
  it('token-exchange failure establishes no session and denies gated views (Req 5.6)', async () => {
    app = await buildGatedApp(failingExchange);

    const state = await initiateLogin(app);
    const cb = await app.inject({
      method: 'GET',
      url: `/auth/callback?code=auth-code-3&state=${encodeURIComponent(state)}`,
    });

    // No session established: auth error and no session cookie.
    expect(cb.statusCode).toBe(401);
    expect(cb.headers['set-cookie']).toBeUndefined();
    expect(cb.json()).toEqual({ error: 'auth_failed' });

    // The unauthenticated client is denied the gated view (API client).
    const gated = await app.inject({ method: 'GET', url: GATED_PATH });
    expect(gated.statusCode).toBe(401);
    expect(gated.json()).toEqual({ error: 'authentication_required' });
  });

  // Req 5.6 (browser variant): after an exchange failure a browser navigating
  // to a gated view is redirected to sign-in.
  it('after auth failure a browser gated navigation is redirected to sign-in (Req 5.6)', async () => {
    app = await buildGatedApp(failingExchange);

    const state = await initiateLogin(app);
    await app.inject({
      method: 'GET',
      url: `/auth/callback?code=auth-code-4&state=${encodeURIComponent(state)}`,
    });

    const gated = await app.inject({
      method: 'GET',
      url: GATED_PATH,
      headers: { accept: 'text/html' },
    });
    expect(gated.statusCode).toBe(302);
    expect(gated.headers.location).toBe('/auth/login');
  });
});
