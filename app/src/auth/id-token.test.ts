import { describe, it, expect } from 'vitest';
import { decodeIdTokenClaims, extractUserAttributes } from './id-token.js';

/**
 * Unit tests for id_token claim decoding + User_Attributes extraction (Task 8.2).
 *
 * Requirements: 5.3.
 */

/** Build an unsigned JWS-shaped stub id_token whose payload carries `claims`. */
function stubIdToken(claims: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${header}.${payload}.`;
}

describe('decodeIdTokenClaims', () => {
  it('decodes the payload segment of a well-formed token', () => {
    const token = stubIdToken({ preferred_username: 'a@txst.edu', name: 'A B' });
    expect(decodeIdTokenClaims(token)).toEqual({
      preferred_username: 'a@txst.edu',
      name: 'A B',
    });
  });

  it('returns null for a token without three segments', () => {
    expect(decodeIdTokenClaims('only.two')).toBeNull();
    expect(decodeIdTokenClaims('nodots')).toBeNull();
  });

  it('returns null when the payload is not valid JSON', () => {
    const bad = `${Buffer.from('h').toString('base64url')}.${Buffer.from('not-json').toString('base64url')}.sig`;
    expect(decodeIdTokenClaims(bad)).toBeNull();
  });

  it('returns null when the payload is a JSON array, not an object', () => {
    const arr = `h.${Buffer.from(JSON.stringify([1, 2])).toString('base64url')}.sig`;
    expect(decodeIdTokenClaims(arr)).toBeNull();
  });
});

describe('extractUserAttributes', () => {
  it('prefers preferred_username for the UPN and reads name for display name', () => {
    const attrs = extractUserAttributes({
      preferred_username: 'jane@txst.edu',
      upn: 'jane_upn@txst.edu',
      email: 'jane@example.com',
      name: 'Jane Doe',
    });
    expect(attrs).toEqual({ upn: 'jane@txst.edu', displayName: 'Jane Doe' });
  });

  it('falls back to upn then email when preferred_username is absent', () => {
    expect(extractUserAttributes({ upn: 'u@txst.edu', name: 'U' })).toEqual({
      upn: 'u@txst.edu',
      displayName: 'U',
    });
    expect(extractUserAttributes({ email: 'e@txst.edu', name: 'E' })).toEqual({
      upn: 'e@txst.edu',
      displayName: 'E',
    });
  });

  it('trims surrounding whitespace on extracted values', () => {
    expect(extractUserAttributes({ preferred_username: '  x@txst.edu ', name: ' X Y ' })).toEqual({
      upn: 'x@txst.edu',
      displayName: 'X Y',
    });
  });

  it('returns null when the UPN/email claim is missing', () => {
    expect(extractUserAttributes({ name: 'No UPN' })).toBeNull();
  });

  it('returns null when the display name is missing', () => {
    expect(extractUserAttributes({ preferred_username: 'x@txst.edu' })).toBeNull();
  });

  it('treats empty/whitespace claims as absent', () => {
    expect(extractUserAttributes({ preferred_username: '   ', name: 'X' })).toBeNull();
    expect(extractUserAttributes({ preferred_username: 'x@txst.edu', name: '' })).toBeNull();
  });

  it('returns null for null claims', () => {
    expect(extractUserAttributes(null)).toBeNull();
  });
});
