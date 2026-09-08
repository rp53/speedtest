/**
 * `id_token` claim extraction for the Entra OIDC callback (Task 8.2).
 *
 * After exchanging the authorization code, the callback validates the returned
 * `id_token` and extracts `User_Attributes` — the UPN/email and display name —
 * to establish the session (design.md "4. Entra OAuth / OIDC flow"; Req 5.3).
 *
 * This module provides the pure parsing/extraction step:
 *  - {@link decodeIdTokenClaims} — decode a JWT's payload (the middle,
 *    base64url-encoded segment) into a claims object, without signature
 *    verification. Returns `null` for a structurally invalid token.
 *  - {@link extractUserAttributes} — map the standard Entra claims to
 *    {@link UserAttributes}: UPN/email from `preferred_username` / `upn` /
 *    `email`, display name from `name`. Returns `null` when the required
 *    attributes are absent.
 *
 * Keeping extraction pure and returning `null` on absence lets Task 8.3 layer
 * the "missing required attributes → deny session + auth error" policy
 * (Req 5.4) on top without changing this module.
 *
 * Cryptographic signature validation (verifying the token was issued by the
 * configured tenant) is intentionally out of scope for this task's parsing
 * step; the injectable token-exchange seam and this extractor are structured so
 * a signature/issuer check can be added alongside without reshaping the flow.
 *
 * Requirements: 5.3
 */

import type { UserAttributes } from '../types.js';

/** The subset of Entra `id_token` claims this module reads. */
export interface IdTokenClaims {
  /** Usually the UPN/email in Entra v2.0 id_tokens. */
  preferred_username?: unknown;
  /** User principal name (may be present depending on tenant config). */
  upn?: unknown;
  /** Email claim (present when the `email` scope/optional claim is configured). */
  email?: unknown;
  /** Display name. */
  name?: unknown;
  /** Any other claims are permitted and ignored here. */
  [claim: string]: unknown;
}

/**
 * Decode the payload (claims) of a JWT `id_token` without verifying its
 * signature.
 *
 * A JWS compact serialization is `header.payload.signature`; this reads the
 * middle segment, base64url-decodes it, and JSON-parses it. Returns `null` when
 * the token does not have three segments, the payload is not valid base64url
 * JSON, or the parsed value is not a JSON object — so a malformed token is
 * rejected rather than throwing.
 *
 * @param idToken The raw compact-serialized JWT.
 * @returns The decoded claims object, or `null` if the token is malformed.
 */
export function decodeIdTokenClaims(idToken: string): IdTokenClaims | null {
  if (typeof idToken !== 'string') {
    return null;
  }
  const segments = idToken.split('.');
  if (segments.length !== 3) {
    return null;
  }
  const payloadSegment = segments[1];
  if (payloadSegment === undefined || payloadSegment === '') {
    return null;
  }
  let json: string;
  try {
    json = Buffer.from(payloadSegment, 'base64url').toString('utf8');
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  return parsed as IdTokenClaims;
}

/** Return `value` iff it is a non-empty (after trim) string, else `undefined`. */
function nonEmptyString(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim() !== '') {
    return value.trim();
  }
  return undefined;
}

/**
 * Extract {@link UserAttributes} (UPN/email + display name) from decoded
 * `id_token` claims (Req 5.3).
 *
 * The UPN/email is taken from the first present, non-empty claim in the order
 * `preferred_username`, `upn`, `email` (Entra v2.0 typically supplies the UPN
 * in `preferred_username`). The display name is taken from `name`.
 *
 * Returns `null` when either the UPN/email or the display name is absent, so
 * the caller can apply the missing-attribute policy (Task 8.3, Req 5.4). This
 * function does not itself decide the denial — it only reports absence.
 *
 * @param claims Decoded id_token claims (from {@link decodeIdTokenClaims}).
 * @returns The extracted user attributes, or `null` if a required one is missing.
 */
export function extractUserAttributes(claims: IdTokenClaims | null): UserAttributes | null {
  if (claims === null) {
    return null;
  }
  const upn =
    nonEmptyString(claims.preferred_username) ??
    nonEmptyString(claims.upn) ??
    nonEmptyString(claims.email);
  const displayName = nonEmptyString(claims.name);

  if (upn === undefined || displayName === undefined) {
    return null;
  }
  return { upn, displayName };
}
