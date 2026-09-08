import { describe, it, expect, afterEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { InMemoryPkceStateStore } from './state-store.js';
import { InMemorySessionStore } from './session-store.js';
import { SESSION_COOKIE_NAME } from './callback-route.js';
import type { TokenExchange, TokenExchangeParams } from './token-exchange.js';

/**
 * Integration tests for `GET /auth/callback` + `POST /auth/logout` (Task 8.2).
 *
 * Drives the full flow with `app.inject`: first `GET /auth/login` to obtain a
 * signed `state` and a server-side PKCE verifier, then the callback with an
 * injected token exchange returning a stub id_token — no live network.
 *
 * Verifies state verification + single-use PKCE consumption, code exchange,
 * User_Attributes extraction, server-side session establishment with an
 * httpOnly/Secure/SameSite=Lax session-id cookie (tokens never on the wire),
 * and logout destroying the session (Req 5.3, 5.7).
 *
 * Requirements: 5.3, 5.7.
 */

const ENTRA_ENV = {
  ENTRA_CLIENT_ID: 'client-xyz',
  ENTRA_TENANT_ID: 'tenant-abc',
  ENTRA_REDIRECT_URI: 'https://portal.example.edu/auth/callback',
  AUTH_REQUIRED: 'true',
};

const STATE_SECRET = 'unit-test-state-secret-abcdefghijklmnop';

/** Build a stub JWS-shaped id_token from claims (unsigned; parsed, not verified). */
function stubIdToken(claims: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${header}.${payload}.`;
}

/** A token exchange that returns a fixed id_token and records its inputs. */
function stubExchange(idToken: string): { fn: TokenExchange; calls: TokenExchangeParams[] } {
  const calls: TokenExchangeParams[] = [];
  const fn: TokenExchange = async (params) => {
    calls.push(params);
    return { id_token: idToken, access_token: 'at', refresh_token: 'rt' };
  };
  return { fn, calls };
}

/** Run GET /auth/login and return the signed state parameter it issued. */
async function initiateLogin(app: FastifyInstance): Promise<string> {
  const res = await app.inject({ method: 'GET', url: '/auth/login' });
  const location = res.headers.location as string;
  const state = new URL(location).searchParams.get('state');
  if (!state) throw new Error('login did not issue a state');
  return state;
}

describe('GET /auth/callback + POST /auth/logout', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  it('exchanges the code, establishes a session, and sets a hardened session cookie', async () => {
    const pkceStateStore = new InMemoryPkceStateStore();
    const sessionStore = new InMemorySessionStore();
    const { fn, calls } = stubExchange(
      stubIdToken({ preferred_username: 'jane@txst.edu', name: 'Jane Doe' }),
    );

    app = await buildApp({
      env: ENTRA_ENV,
      stateSecret: STATE_SECRET,
      pkceStateStore,
      sessionStore,
      tokenExchange: fn,
      secureCookie: true,
    });

    const state = await initiateLogin(app);

    const res = await app.inject({
      method: 'GET',
      url: `/auth/callback?code=auth-code-123&state=${encodeURIComponent(state)}`,
    });

    // Redirects into the app on success.
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/');

    // The code + stored verifier reached the exchange.
    expect(calls).toHaveLength(1);
    expect(calls[0]?.code).toBe('auth-code-123');
    expect(calls[0]?.codeVerifier).toBeTruthy();

    // A hardened session cookie is set: httpOnly, Secure, SameSite=Lax.
    const setCookie = res.headers['set-cookie'];
    const cookieStr = Array.isArray(setCookie) ? setCookie.join('\n') : String(setCookie);
    expect(cookieStr).toContain(`${SESSION_COOKIE_NAME}=`);
    expect(cookieStr).toMatch(/HttpOnly/i);
    expect(cookieStr).toMatch(/Secure/i);
    expect(cookieStr).toMatch(/SameSite=Lax/i);

    // Tokens must never appear in the client-visible response.
    expect(cookieStr).not.toContain('header.');
    expect(res.payload).not.toContain('header.');

    // The session was established server-side with the extracted attributes.
    const cookies = res.cookies as Array<{ name: string; value: string }>;
    const sid = cookies.find((c) => c.name === SESSION_COOKIE_NAME)?.value as string;
    expect(sid).toBeTruthy();
    const record = sessionStore.get(sid);
    expect(record?.user).toEqual({ upn: 'jane@txst.edu', displayName: 'Jane Doe' });
    // Tokens are held server-side only.
    expect(record?.tokens.idToken).toContain('.');
  });

  it('rejects a callback with a forged/invalid state (Req 5.1)', async () => {
    const { fn } = stubExchange(stubIdToken({ preferred_username: 'x@txst.edu', name: 'X' }));
    app = await buildApp({ env: ENTRA_ENV, stateSecret: STATE_SECRET, tokenExchange: fn });

    const res = await app.inject({
      method: 'GET',
      url: '/auth/callback?code=abc&state=not-a-valid-signed-state',
    });
    expect(res.statusCode).toBe(401);
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('rejects a replayed state (single-use PKCE consumption)', async () => {
    const pkceStateStore = new InMemoryPkceStateStore();
    const sessionStore = new InMemorySessionStore();
    const { fn } = stubExchange(stubIdToken({ preferred_username: 'x@txst.edu', name: 'X' }));
    app = await buildApp({
      env: ENTRA_ENV,
      stateSecret: STATE_SECRET,
      pkceStateStore,
      sessionStore,
      tokenExchange: fn,
    });

    const state = await initiateLogin(app);
    const url = `/auth/callback?code=abc&state=${encodeURIComponent(state)}`;

    const first = await app.inject({ method: 'GET', url });
    expect(first.statusCode).toBe(302);

    // Re-using the same state must fail (the PKCE entry was consumed).
    const second = await app.inject({ method: 'GET', url });
    expect(second.statusCode).toBe(401);
  });

  // Req 5.6: token-exchange failure establishes no session and surfaces an
  // auth error (JSON for API clients; see the HTML-page tests below).
  it('on token-exchange failure: no session, no cookie, auth error (Req 5.6)', async () => {
    const pkceStateStore = new InMemoryPkceStateStore();
    const sessionStore = new InMemorySessionStore();
    const failing: TokenExchange = async () => {
      throw new Error('token endpoint said no');
    };
    app = await buildApp({
      env: ENTRA_ENV,
      stateSecret: STATE_SECRET,
      pkceStateStore,
      sessionStore,
      tokenExchange: failing,
    });

    const state = await initiateLogin(app);
    const res = await app.inject({
      method: 'GET',
      url: `/auth/callback?code=abc&state=${encodeURIComponent(state)}`,
    });
    expect(res.statusCode).toBe(401);
    // No session cookie is set on failure.
    expect(res.headers['set-cookie']).toBeUndefined();
    // A user-facing auth error is surfaced (JSON body for API clients).
    expect(res.json()).toEqual({ error: 'auth_failed' });
  });

  // Req 5.4: a token missing required attributes denies the session and shows
  // an authentication error.
  it('when required attributes are absent: session denied, no cookie, auth error (Req 5.4)', async () => {
    const pkceStateStore = new InMemoryPkceStateStore();
    const sessionStore = new InMemorySessionStore();
    const { fn } = stubExchange(stubIdToken({ name: 'No UPN Here' }));
    app = await buildApp({
      env: ENTRA_ENV,
      stateSecret: STATE_SECRET,
      pkceStateStore,
      sessionStore,
      tokenExchange: fn,
    });

    const state = await initiateLogin(app);
    const res = await app.inject({
      method: 'GET',
      url: `/auth/callback?code=abc&state=${encodeURIComponent(state)}`,
    });
    expect(res.statusCode).toBe(401);
    // No session cookie is set (session denied).
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.json()).toEqual({ error: 'missing_attributes' });
  });

  // Req 5.4: browsers navigating to the callback get a rendered HTML auth
  // error page (not raw JSON), still with no session cookie.
  it('renders an HTML auth-error page to browsers on missing attributes (Req 5.4)', async () => {
    const pkceStateStore = new InMemoryPkceStateStore();
    const sessionStore = new InMemorySessionStore();
    const { fn } = stubExchange(stubIdToken({ name: 'No UPN Here' }));
    app = await buildApp({
      env: ENTRA_ENV,
      stateSecret: STATE_SECRET,
      pkceStateStore,
      sessionStore,
      tokenExchange: fn,
    });

    const state = await initiateLogin(app);
    const res = await app.inject({
      method: 'GET',
      url: `/auth/callback?code=abc&state=${encodeURIComponent(state)}`,
      headers: { accept: 'text/html,application/xhtml+xml' },
    });
    expect(res.statusCode).toBe(401);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.payload).toContain('data-auth-error="missing_attributes"');
    expect(res.payload).toMatch(/Authentication failed/i);
    // Offers a path back to sign-in.
    expect(res.payload).toContain('/auth/login');
  });

  // Req 5.6: browser gets an HTML auth-error page on exchange failure, no cookie.
  it('renders an HTML auth-error page to browsers on auth failure (Req 5.6)', async () => {
    const pkceStateStore = new InMemoryPkceStateStore();
    const sessionStore = new InMemorySessionStore();
    const failing: TokenExchange = async () => {
      throw new Error('token endpoint said no');
    };
    app = await buildApp({
      env: ENTRA_ENV,
      stateSecret: STATE_SECRET,
      pkceStateStore,
      sessionStore,
      tokenExchange: failing,
    });

    const state = await initiateLogin(app);
    const res = await app.inject({
      method: 'GET',
      url: `/auth/callback?code=abc&state=${encodeURIComponent(state)}`,
      headers: { accept: 'text/html' },
    });
    expect(res.statusCode).toBe(401);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.payload).toContain('data-auth-error="auth_failed"');
  });

  it('logout destroys the server-side session and clears the cookie', async () => {
    const pkceStateStore = new InMemoryPkceStateStore();
    const sessionStore = new InMemorySessionStore();
    const { fn } = stubExchange(stubIdToken({ preferred_username: 'x@txst.edu', name: 'X' }));
    app = await buildApp({
      env: ENTRA_ENV,
      stateSecret: STATE_SECRET,
      pkceStateStore,
      sessionStore,
      tokenExchange: fn,
    });

    const state = await initiateLogin(app);
    const cb = await app.inject({
      method: 'GET',
      url: `/auth/callback?code=abc&state=${encodeURIComponent(state)}`,
    });
    const cookies = cb.cookies as Array<{ name: string; value: string }>;
    const sid = cookies.find((c) => c.name === SESSION_COOKIE_NAME)?.value as string;
    expect(sessionStore.get(sid)).toBeDefined();

    const out = await app.inject({
      method: 'POST',
      url: '/auth/logout',
      cookies: { [SESSION_COOKIE_NAME]: sid },
    });
    expect(out.statusCode).toBe(204);
    // Server-side session gone.
    expect(sessionStore.get(sid)).toBeUndefined();
    // Cookie cleared on the client.
    const cleared = out.headers['set-cookie'];
    const clearedStr = Array.isArray(cleared) ? cleared.join('\n') : String(cleared);
    expect(clearedStr).toContain(`${SESSION_COOKIE_NAME}=`);
  });
});
