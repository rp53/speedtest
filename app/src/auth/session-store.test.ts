import { describe, it, expect } from 'vitest';
import { InMemorySessionStore } from './session-store.js';
import { SESSION_IDLE_TIMEOUT_MS } from './session.js';

/**
 * Unit tests for the server-side session store (Task 8.2).
 *
 * Verifies opaque-id creation, server-side-only retrieval, single-use logout
 * destruction, and idle-expiry-on-read (Req 5.7).
 *
 * Requirements: 5.3, 5.7.
 */

const USER = { upn: 'jane@txst.edu', displayName: 'Jane Doe' };
const TOKENS = { idToken: 'header.payload.sig' };

describe('InMemorySessionStore', () => {
  it('creates an opaque, unguessable session id and stores the record server-side', () => {
    const store = new InMemorySessionStore();
    const sid = store.create({ user: USER, tokens: TOKENS });

    // Opaque, high-entropy id (base64url, 32 bytes -> 43 chars).
    expect(sid).toMatch(/^[A-Za-z0-9_-]{40,}$/);

    const record = store.get(sid);
    expect(record?.user).toEqual(USER);
    expect(record?.tokens).toEqual(TOKENS);
  });

  it('returns undefined for an unknown id', () => {
    const store = new InMemorySessionStore();
    expect(store.get('nope')).toBeUndefined();
  });

  it('destroys a session so a later read misses (logout)', () => {
    const store = new InMemorySessionStore();
    const sid = store.create({ user: USER, tokens: TOKENS });
    store.destroy(sid);
    expect(store.get(sid)).toBeUndefined();
  });

  it('expires a session after the idle threshold on read (Req 5.7)', () => {
    let now = 1_000_000;
    const store = new InMemorySessionStore(() => now);
    const sid = store.create({ user: USER, tokens: TOKENS });

    // Just under the threshold: still live.
    now += SESSION_IDLE_TIMEOUT_MS - 1;
    expect(store.get(sid)).toBeDefined();

    // A fresh session, then advance to exactly the threshold: expired (inclusive).
    const sid2 = store.create({ user: USER, tokens: TOKENS });
    now += SESSION_IDLE_TIMEOUT_MS;
    expect(store.get(sid2)).toBeUndefined();
  });

  it('slides the idle window forward on each successful read', () => {
    let now = 0;
    const store = new InMemorySessionStore(() => now);
    const sid = store.create({ user: USER, tokens: TOKENS });

    // Read repeatedly just under the threshold each time; the session survives
    // well past a single idle window because activity keeps sliding it forward.
    for (let i = 0; i < 5; i++) {
      now += SESSION_IDLE_TIMEOUT_MS - 1;
      expect(store.get(sid)).toBeDefined();
    }
    // Total elapsed is ~5x the idle window, but the session is still alive.
    expect(now).toBeGreaterThan(SESSION_IDLE_TIMEOUT_MS * 4);
  });

  it('removes an expired session so a subsequent read still misses', () => {
    let now = 0;
    const store = new InMemorySessionStore(() => now);
    const sid = store.create({ user: USER, tokens: TOKENS });
    now += SESSION_IDLE_TIMEOUT_MS;
    expect(store.get(sid)).toBeUndefined();
    // Even without advancing time further, the record is gone.
    expect(store.get(sid)).toBeUndefined();
  });
});
