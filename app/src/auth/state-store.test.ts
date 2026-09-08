import { describe, it, expect } from 'vitest';
import { InMemoryPkceStateStore } from './state-store.js';

/**
 * Unit tests for the short-lived PKCE/state store (Task 8.1).
 * Requirements: 5.1 (single-use state, verifier held server-side).
 */
describe('InMemoryPkceStateStore', () => {
  it('returns a saved entry exactly once (single-use)', () => {
    const store = new InMemoryPkceStateStore();
    store.save('state-1', { codeVerifier: 'verifier-1', createdAt: Date.now() });

    const first = store.consume('state-1');
    expect(first?.codeVerifier).toBe('verifier-1');
    // Replaying the same state finds nothing.
    expect(store.consume('state-1')).toBeUndefined();
  });

  it('returns undefined for an unknown state', () => {
    const store = new InMemoryPkceStateStore();
    expect(store.consume('nope')).toBeUndefined();
  });

  it('treats entries older than the TTL as expired', () => {
    let now = 1_000_000;
    const ttl = 10_000;
    const store = new InMemoryPkceStateStore(ttl, () => now);
    store.save('state-2', { codeVerifier: 'v', createdAt: now });

    // Advance beyond the TTL.
    now += ttl + 1;
    expect(store.consume('state-2')).toBeUndefined();
  });

  it('returns an entry that is within the TTL', () => {
    let now = 500;
    const ttl = 10_000;
    const store = new InMemoryPkceStateStore(ttl, () => now);
    store.save('state-3', { codeVerifier: 'v3', createdAt: now });

    now += ttl; // exactly at the boundary is not "> ttl", so still valid
    expect(store.consume('state-3')?.codeVerifier).toBe('v3');
  });
});
