/**
 * PKCE and CSRF-state helpers for the Entra auth-code flow (Task 8.1).
 *
 * These are the pure, testable building blocks of the login-initiation route:
 *
 *  - {@link generateCodeVerifier} — a high-entropy PKCE `code_verifier`
 *    (RFC 7636 §4.1): 43–128 chars from the unreserved set, produced from
 *    `node:crypto` randomness.
 *  - {@link deriveCodeChallenge} — the S256 `code_challenge` for a verifier
 *    (RFC 7636 §4.2): `BASE64URL(SHA256(ASCII(verifier)))`.
 *  - {@link generateState} — a random, opaque `state` nonce for CSRF protection
 *    (Req 5.1).
 *  - {@link signState} / {@link verifyState} — HMAC signing so the `state`
 *    round-tripped through Entra can be authenticated on the callback and is not
 *    forgeable by a third party.
 *
 * Derivation is deterministic (same verifier → same challenge), so it can be
 * asserted directly against RFC 7636's worked example. Generation uses CSPRNG
 * bytes and is therefore only checked for shape/entropy invariants.
 *
 * See design.md:
 *  - "4. Entra OAuth / OIDC flow" — auth-code + PKCE with a signed, single-use
 *    `state` for CSRF (Req 5.1).
 *
 * Requirements: 5.1
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** RFC 7636 §4.1 lower bound for the code_verifier length. */
export const CODE_VERIFIER_MIN_LENGTH = 43;
/** RFC 7636 §4.1 upper bound for the code_verifier length. */
export const CODE_VERIFIER_MAX_LENGTH = 128;

/**
 * Base64url-encode a buffer without padding (RFC 4648 §5), the encoding PKCE
 * and OAuth `state` use. `Buffer`'s `'base64url'` output is already unpadded.
 */
function base64UrlEncode(buf: Buffer): string {
  return buf.toString('base64url');
}

/**
 * Generate a PKCE `code_verifier` (RFC 7636 §4.1).
 *
 * Produces a base64url string from 32 random bytes (via `node:crypto`), which
 * yields a 43-character verifier — within the RFC's 43–128 range and drawn
 * entirely from the unreserved character set `[A-Za-z0-9-._~]` (base64url has
 * no `+`, `/`, or `=`).
 *
 * @returns A fresh, high-entropy code_verifier.
 */
export function generateCodeVerifier(): string {
  // 32 bytes -> 43 base64url chars, satisfying the 43..128 length bound.
  return base64UrlEncode(randomBytes(32));
}

/**
 * Derive the S256 `code_challenge` for a `code_verifier` (RFC 7636 §4.2):
 * `BASE64URL(SHA256(ASCII(code_verifier)))`.
 *
 * Pure and deterministic: the same verifier always yields the same challenge.
 *
 * @param codeVerifier The PKCE code_verifier.
 * @returns The base64url-encoded SHA-256 challenge.
 */
export function deriveCodeChallenge(codeVerifier: string): string {
  const digest = createHash('sha256').update(codeVerifier, 'ascii').digest();
  return base64UrlEncode(digest);
}

/**
 * Generate an opaque, high-entropy `state` value for CSRF protection (Req 5.1).
 *
 * 32 random bytes base64url-encoded. This is the raw nonce; sign it with
 * {@link signState} before placing it in the authorize URL so the callback can
 * authenticate it.
 */
export function generateState(): string {
  return base64UrlEncode(randomBytes(32));
}

/**
 * Sign a `state` nonce with HMAC-SHA256 and return a `"<state>.<sig>"` token.
 *
 * The signature binds the nonce to the server's secret so a third party cannot
 * forge a valid `state`, giving CSRF protection on the callback (Req 5.1). The
 * nonce itself is still stored server-side (see {@link PkceStateStore}) so the
 * `state` is also single-use.
 *
 * @param state  The raw state nonce (e.g. from {@link generateState}).
 * @param secret The signing secret (server-held, never sent to the client).
 * @returns A `"<state>.<base64url-hmac>"` token safe to place in a URL.
 */
export function signState(state: string, secret: string): string {
  const sig = createHmac('sha256', secret).update(state).digest('base64url');
  return `${state}.${sig}`;
}

/**
 * Verify a `"<state>.<sig>"` token and return the underlying state nonce.
 *
 * Recomputes the HMAC over the nonce and compares it to the presented signature
 * in constant time. Returns the nonce on success, or `null` when the token is
 * malformed or the signature does not match (so a forged/tampered `state` is
 * rejected — Req 5.1).
 *
 * @param token  The signed token produced by {@link signState}.
 * @param secret The signing secret.
 * @returns The verified state nonce, or `null` if verification fails.
 */
export function verifyState(token: string, secret: string): string | null {
  const lastDot = token.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === token.length - 1) {
    return null;
  }
  const state = token.slice(0, lastDot);
  const presented = token.slice(lastDot + 1);
  const expected = createHmac('sha256', secret).update(state).digest('base64url');

  const presentedBuf = Buffer.from(presented);
  const expectedBuf = Buffer.from(expected);
  if (presentedBuf.length !== expectedBuf.length) {
    return null;
  }
  if (!timingSafeEqual(presentedBuf, expectedBuf)) {
    return null;
  }
  return state;
}
