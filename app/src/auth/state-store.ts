/**
 * Short-lived server-side store for PKCE verifier + state (Task 8.1).
 *
 * The login route generates a PKCE `code_verifier` and a CSRF `state` nonce and
 * must remember them until the browser returns to `GET /auth/callback`
 * (Task 8.2). The `code_verifier` MUST NOT be sent to the browser, and the
 * `state` MUST be single-use, so both are held server-side keyed by the state
 * nonce (design.md "4. Entra OAuth / OIDC flow": store verifier+state
 * server-side in a short-lived store).
 *
 * This module provides:
 *  - {@link PkceStateStore} — the interface the login route depends on (so the
 *    callback in Task 8.2 can consume the same abstraction, and tests can
 *    substitute a fake).
 *  - {@link InMemoryPkceStateStore} — a default TTL-bounded in-memory
 *    implementation. `consume` is single-use: it returns the entry and deletes
 *    it, so a replayed `state` finds nothing.
 *
 * Requirements: 5.1
 */

/** A stored PKCE login attempt awaiting its callback. */
export interface PkceStateEntry {
  /** The PKCE code_verifier to exchange on the callback (never sent to the client). */
  codeVerifier: string;
  /** Epoch ms when this entry was created, used for TTL expiry. */
  createdAt: number;
}

/**
 * The persistence seam the login/callback routes depend on.
 *
 * `save` records a pending attempt under its `state` nonce; `consume` atomically
 * returns and removes it (single-use), yielding `undefined` for an unknown,
 * already-consumed, or expired `state`.
 */
export interface PkceStateStore {
  /** Record a pending login attempt keyed by its state nonce. */
  save(state: string, entry: PkceStateEntry): void;
  /**
   * Return and remove the pending attempt for `state`, or `undefined` if it is
   * absent, already consumed, or expired.
   */
  consume(state: string): PkceStateEntry | undefined;
}

/** Default time-to-live for a pending login attempt (10 minutes). */
export const DEFAULT_PKCE_STATE_TTL_MS = 10 * 60 * 1000;

/**
 * A TTL-bounded, single-use in-memory {@link PkceStateStore}.
 *
 * Suitable for a single app instance; a distributed deployment would supply a
 * shared implementation via the same interface. Entries older than `ttlMs` are
 * treated as expired and never returned, and `consume` deletes on read so a
 * `state` can be redeemed at most once.
 */
export class InMemoryPkceStateStore implements PkceStateStore {
  private readonly entries = new Map<string, PkceStateEntry>();

  constructor(
    private readonly ttlMs: number = DEFAULT_PKCE_STATE_TTL_MS,
    private readonly now: () => number = () => Date.now(),
  ) {}

  save(state: string, entry: PkceStateEntry): void {
    this.entries.set(state, entry);
  }

  consume(state: string): PkceStateEntry | undefined {
    const entry = this.entries.get(state);
    if (entry === undefined) {
      return undefined;
    }
    // Single-use: remove regardless of whether it turns out to be expired.
    this.entries.delete(state);
    if (this.now() - entry.createdAt > this.ttlMs) {
      return undefined;
    }
    return entry;
  }
}
