import { describe, it, expect, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import { InMemorySessionStore } from './session-store.js';
import { requireAuth } from './require-auth.js';
import { SESSION_COOKIE_NAME } from './callback-route.js';
import type { UserAttributes } from '../types.js';

/**
 * Unit tests for the `requireAuth` gating guard (Task 8.3).
 *
 * Req 5.6: on auth failure (no valid session) the Portal denies access to any
 * views gated behind authentication. These tests mount the guard on a gated
 * route and assert:
 *  - no session -> denied (JSON 401 for API clients, redirect for browsers),
 *    handler never runs;
 *  - expired session -> denied (idle-expiry enforced on read, Req 5.7);
 *  - valid session -> allowed, and the handler sees `request.session`.
 *
 * Requirements: 5.6
 */

const USER: UserAttributes = { upn: 'jane@txst.edu', displayName: 'Jane Doe' };

/** Build an app with one gated route guarded by `requireAuth`. */
async function buildGatedApp(sessionStore: InMemorySessionStore): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  await app.register(fastifyCookie);
  const guard = requireAuth({ sessionStore });
  app.get('/gated', { preHandler: guard }, async (request) => {
    // Reaching here means the guard allowed the request.
    return { ok: true, upn: request.session?.user.upn ?? null };
  });
  await app.ready();
  return app;
}

describe('requireAuth gating guard (Req 5.6)', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  it('denies a gated view with no session (API client) — 401, handler not run', async () => {
    const store = new InMemorySessionStore();
    app = await buildGatedApp(store);

    const res = await app.inject({ method: 'GET', url: '/gated' });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'authentication_required' });
  });

  it('redirects a browser navigation with no session to sign-in', async () => {
    const store = new InMemorySessionStore();
    app = await buildGatedApp(store);

    const res = await app.inject({
      method: 'GET',
      url: '/gated',
      headers: { accept: 'text/html' },
    });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/auth/login');
  });

  it('denies a gated view when the session has idled out (Req 5.7)', async () => {
    // A clock we advance past the 30-minute idle threshold.
    let now = 1_000_000;
    const store = new InMemorySessionStore(() => now);
    const sid = store.create({
      user: USER,
      tokens: { idToken: 'header.payload.' },
    });
    app = await buildGatedApp(store);

    // Push time forward past the idle timeout so the session expires on read.
    now += 31 * 60 * 1000;

    const res = await app.inject({
      method: 'GET',
      url: '/gated',
      cookies: { [SESSION_COOKIE_NAME]: sid },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'authentication_required' });
  });

  it('allows a gated view with a valid session and exposes request.session', async () => {
    const store = new InMemorySessionStore();
    const sid = store.create({
      user: USER,
      tokens: { idToken: 'header.payload.' },
    });
    app = await buildGatedApp(store);

    const res = await app.inject({
      method: 'GET',
      url: '/gated',
      cookies: { [SESSION_COOKIE_NAME]: sid },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, upn: 'jane@txst.edu' });
  });
});
