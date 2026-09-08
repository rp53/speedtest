import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import {
  CODE_VERIFIER_MIN_LENGTH,
  CODE_VERIFIER_MAX_LENGTH,
  generateCodeVerifier,
  deriveCodeChallenge,
  generateState,
  signState,
  verifyState,
} from './pkce.js';

/**
 * Unit tests for the PKCE + CSRF-state helpers (Task 8.1).
 *
 * Covers S256 code_challenge derivation (including the RFC 7636 worked
 * example), code_verifier shape/entropy, and state signing/verification.
 * Requirements: 5.1.
 */
describe('deriveCodeChallenge (S256)', () => {
  it('matches the RFC 7636 Appendix B worked example', () => {
    // RFC 7636 Appendix B fixed vectors.
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    const expectedChallenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
    expect(deriveCodeChallenge(verifier)).toBe(expectedChallenge);
  });

  it('equals BASE64URL(SHA256(ASCII(verifier))) with no padding', () => {
    const verifier = generateCodeVerifier();
    const expected = createHash('sha256')
      .update(verifier, 'ascii')
      .digest('base64url');
    const challenge = deriveCodeChallenge(verifier);
    expect(challenge).toBe(expected);
    // base64url: no '+', '/', or '=' padding.
    expect(challenge).not.toMatch(/[+/=]/);
  });

  it('is deterministic for the same verifier', () => {
    const verifier = generateCodeVerifier();
    expect(deriveCodeChallenge(verifier)).toBe(deriveCodeChallenge(verifier));
  });
});

describe('generateCodeVerifier', () => {
  it('produces an RFC 7636-legal, unreserved-charset verifier', () => {
    const verifier = generateCodeVerifier();
    expect(verifier.length).toBeGreaterThanOrEqual(CODE_VERIFIER_MIN_LENGTH);
    expect(verifier.length).toBeLessThanOrEqual(CODE_VERIFIER_MAX_LENGTH);
    // RFC 7636 unreserved set: ALPHA / DIGIT / "-" / "." / "_" / "~".
    expect(verifier).toMatch(/^[A-Za-z0-9\-._~]+$/);
  });

  it('produces distinct verifiers across calls (entropy)', () => {
    const values = new Set(Array.from({ length: 50 }, () => generateCodeVerifier()));
    expect(values.size).toBe(50);
  });
});

describe('state signing', () => {
  const secret = 'test-signing-secret-value-1234567890';

  it('round-trips: verifyState returns the signed nonce', () => {
    const nonce = generateState();
    const token = signState(nonce, secret);
    expect(verifyState(token, secret)).toBe(nonce);
  });

  it('rejects a token signed with a different secret', () => {
    const token = signState(generateState(), secret);
    expect(verifyState(token, 'a-different-secret-value-0987654321')).toBeNull();
  });

  it('rejects a tampered state payload', () => {
    const nonce = generateState();
    const token = signState(nonce, secret);
    const sig = token.slice(token.lastIndexOf('.') + 1);
    const tampered = `${nonce}TAMPER.${sig}`;
    expect(verifyState(tampered, secret)).toBeNull();
  });

  it('rejects malformed tokens with no signature separator', () => {
    expect(verifyState('no-separator', secret)).toBeNull();
    expect(verifyState('trailing.', secret)).toBeNull();
    expect(verifyState('.leading', secret)).toBeNull();
  });
});
