import { describe, it, expect, afterEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { InMemoryPkceStateStore } from './state-store.js';
import { deriveCodeChallenge, verifyState } from './pkce.js';

/**
 * Integration tests for `GET /auth/login` (Task 8.1).
 *
 * Verifies the 302 redirect to the Entra authorize endpoint with the correct
 * PKCE + signed-state parameters, that the redirect is issued promptly (Req 5.2),
 * that the verifier is persisted server-side (not leaked to the client), and
 * that the route is only registered when the Entra config is present.
 *
 * Requirements: 5.1, 5.2, 5.10.
 */

const ENTRA_ENV = {
  ENTRA_CLIENT_ID: 'client-xyz',
  ENTRA_TENANT_ID: 'tenant-abc',
  ENTRA_REDIRECT_URI: 'https://portal.example.edu/auth/callback',
  AUTH_REQUIRED: 'true',
};

const STATE_SECRET = 'unit-test-state-secret-abcdefghijklmnop';

describe('GET /auth/login', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  it('302-redirects to the Entra authorize URL with PKCE + state', async () => {
    const store = new InMemoryPkceStateStore();
    app = await buildApp({ env: ENTRA_ENV, stateSecret: STATE_SECRET, pkceStateStore: store });

    const res = await app.inject({ method: 'GET', url: '/auth/login' });

    expect(res.statusCode).toBe(302);
    const location = res.headers.location as string;
    expect(location).toBeDefined();

    const url = new URL(location);
    expect(`${url.origin}${url.pathname}`).toBe(
      'https://login.microsoftonline.com/tenant-abc/oauth2/v2.0/authorize',
    );
    const q = url.searchParams;
    expect(q.get('client_id')).toBe('client-xyz');
    expect(q.get('redirect_uri')).toBe('https://portal.example.edu/auth/callback');
    expect(q.get('response_type')).toBe('code');
    expect(q.get('scope')).toBe('openid profile email');
    expect(q.get('code_challenge_method')).toBe('S256');
    expect(q.get('code_challenge')).toBeTruthy();
    expect(q.get('state')).toBeTruthy();
  });

  it('persists a verifier server-side that matches the sent challenge, without leaking it', async () => {
    const store = new InMemoryPkceStateStore();
    app = await buildApp({ env: ENTRA_ENV, stateSecret: STATE_SECRET, pkceStateStore: store });

    const res = await app.inject({ method: 'GET', url: '/auth/login' });
    const url = new URL(res.headers.location as string);
    const signedState = url.searchParams.get('state') as string;
    const challenge = url.searchParams.get('code_challenge') as string;

    // The verifier must never appear in the redirect (client-visible) output.
    expect(res.headers.location).not.toContain('code_verifier');

    // The signed state verifies to a raw nonce...
    const nonce = verifyState(signedState, STATE_SECRET);
    expect(nonce).toBeTruthy();

    // ...and consuming the store by that nonce yields the verifier whose S256
    // challenge equals the one that was sent to Entra.
    const entry = store.consume(nonce as string);
    expect(entry).toBeDefined();
    expect(deriveCodeChallenge(entry!.codeVerifier)).toBe(challenge);
    // Single-use: the entry is gone after consumption.
    expect(store.consume(nonce as string)).toBeUndefined();
  });

  it('issues the redirect well within the 2s bound (Req 5.2)', async () => {
    app = await buildApp({ env: ENTRA_ENV, stateSecret: STATE_SECRET });
    const start = Date.now();
    const res = await app.inject({ method: 'GET', url: '/auth/login' });
    const elapsed = Date.now() - start;
    expect(res.statusCode).toBe(302);
    expect(elapsed).toBeLessThan(2000);
  });

  it('produces a fresh verifier/state on each request', async () => {
    app = await buildApp({ env: ENTRA_ENV, stateSecret: STATE_SECRET });
    const a = new URL((await app.inject({ method: 'GET', url: '/auth/login' })).headers.location as string);
    const b = new URL((await app.inject({ method: 'GET', url: '/auth/login' })).headers.location as string);
    expect(a.searchParams.get('code_challenge')).not.toBe(b.searchParams.get('code_challenge'));
    expect(a.searchParams.get('state')).not.toBe(b.searchParams.get('state'));
  });

  it('does not register the login route when Entra config is absent', async () => {
    app = await buildApp({ env: {} });
    const res = await app.inject({ method: 'GET', url: '/auth/login' });
    expect(res.statusCode).toBe(404);
    // The baseline liveness probe still works.
    const health = await app.inject({ method: 'GET', url: '/healthz' });
    expect(health.statusCode).toBe(200);
  });
});
