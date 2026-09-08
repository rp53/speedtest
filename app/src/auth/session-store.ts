/**
 * Server-side session store for the Entra OIDC flow (Task 8.2).
 *
 * On a successful `GET /auth/callback`, the service establishes a server-side
 * session and hands the browser only an opaque **session id** in an `httpOnly`,
 * `Secure`, `SameSite=Lax` cookie. The session's contents — the retrieved
 * `User_Attributes` (UPN/email + display name) and the OIDC tokens — are held
 * **server-side only** and are never exposed to the browser (design.md
 * "4. Entra OAuth / OIDC flow"; Req 5.3).
 *
 * Idle expiry (Req 5.7) is enforced on every read: {@link SessionStore.get}
 * consults {@link isSessionExpired} against the session's `lastActivity` and
 * destroys + reports an expired session as absent, forcing re-auth on the next
 * request. A successful (non-expired) read slides `lastActivity` forward so an
 * active user is not logged out mid-use.
 *
 * This module provides:
 *  - {@link SessionRecord} — the server-side session payload.
 *  - {@link SessionStore} — the persistence seam the callback/logout routes and
 *    (later) the results route (Task 9.1) depend on, so tests and a distributed
 *    deployment can substitute an alternate implementation.
 *  - {@link InMemorySessionStore} — a default in-memory implementation that
 *    generates opaque session ids and enforces idle expiry on read.
 *
 * Requirements: 5.3, 5.7
 */

import { randomBytes } from 'node:crypto';
import type { UserAttributes } from '../types.js';
import { isSessionExpired } from './session.js';

/**
 * A server-side session established after a successful callback.
 *
 * `user` holds the validated {@link UserAttributes}; `tokens` holds the OIDC
 * tokens server-side so they never reach the browser. `lastActivity` is epoch
 * ms of the most recent access and drives idle expiry (Req 5.7).
 */
export interface SessionRecord {
  /** Retrieved user attributes (UPN/email + display name) — Req 5.3. */
  user: UserAttributes;
  /**
   * OIDC tokens held server-side only (never exposed to the browser). The raw
   * `id_token` and any `access_token`/`refresh_token` returned by the token
   * endpoint.
   */
  tokens: {
    idToken: string;
    accessToken?: string | undefined;
    refreshToken?: string | undefined;
  };
  /** Epoch ms of the most recent activity; drives idle expiry (Req 5.7). */
  lastActivity: number;
  /** Epoch ms when the session was first established. */
  createdAt: number;
}

/** The data supplied when creating a session (timestamps are assigned by the store). */
export type NewSession = Pick<SessionRecord, 'user' | 'tokens'>;

/**
 * The persistence seam the callback/logout/results routes depend on.
 *
 * `create` establishes a session and returns its opaque id (the cookie value).
 * `get` returns the session for an id, sliding its activity forward, or
 * `undefined` when the id is unknown or the session has idled out (Req 5.7).
 * `destroy` removes a session (logout — Req 5.3, and expiry cleanup).
 */
export interface SessionStore {
  /** Establish a new session and return its opaque id (the cookie value). */
  create(session: NewSession): string;
  /**
   * Return the live session for `id`, or `undefined` if unknown or expired.
   * A successful read slides `lastActivity` forward to `now`.
   */
  get(id: string): SessionRecord | undefined;
  /** Remove the session for `id` (idempotent). */
  destroy(id: string): void;
}

/**
 * A default in-memory {@link SessionStore} that enforces idle expiry on read.
 *
 * Suitable for a single app instance; a distributed deployment would supply a
 * shared implementation via the same interface. Session ids are opaque,
 * high-entropy base64url tokens (32 random bytes) so they are unguessable.
 *
 * The clock is injectable (`now`) so idle-expiry behavior (Req 5.7) is
 * deterministically testable without real time.
 */
export class InMemorySessionStore implements SessionStore {
  private readonly sessions = new Map<string, SessionRecord>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  create(session: NewSession): string {
    const id = randomBytes(32).toString('base64url');
    const ts = this.now();
    this.sessions.set(id, {
      user: session.user,
      tokens: session.tokens,
      lastActivity: ts,
      createdAt: ts,
    });
    return id;
  }

  get(id: string): SessionRecord | undefined {
    const record = this.sessions.get(id);
    if (record === undefined) {
      return undefined;
    }
    const current = this.now();
    // Idle expiry (Req 5.7): an idled-out session is destroyed and reported
    // absent so the next request forces re-auth.
    if (isSessionExpired(record.lastActivity, current)) {
      this.sessions.delete(id);
      return undefined;
    }
    // Active use slides the idle window forward.
    record.lastActivity = current;
    return record;
  }

  destroy(id: string): void {
    this.sessions.delete(id);
  }
}
