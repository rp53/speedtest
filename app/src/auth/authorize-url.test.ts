import { describe, it, expect } from 'vitest';
import {
  buildAuthorizeUrl,
  ENTRA_DEFAULT_SCOPE,
  ENTRA_LOGIN_HOST,
} from './authorize-url.js';

/**
 * Unit tests for Entra authorize-URL construction (Task 8.1).
 * Requirements: 5.1, 5.2, 5.10.
 */
describe('buildAuthorizeUrl', () => {
  const params = {
    tenantId: 'tenant-abc',
    clientId: 'client-xyz',
    redirectUri: 'https://portal.example.edu/auth/callback',
    codeChallenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    state: 'nonce123.sigABC',
  };

  it('targets the Entra v2.0 authorize endpoint for the tenant', () => {
    const url = new URL(buildAuthorizeUrl(params));
    expect(`${url.origin}${url.pathname}`).toBe(
      `${ENTRA_LOGIN_HOST}/tenant-abc/oauth2/v2.0/authorize`,
    );
  });

  it('sets all required PKCE auth-code query parameters', () => {
    const url = new URL(buildAuthorizeUrl(params));
    const q = url.searchParams;
    expect(q.get('client_id')).toBe('client-xyz');
    expect(q.get('redirect_uri')).toBe('https://portal.example.edu/auth/callback');
    expect(q.get('response_type')).toBe('code');
    expect(q.get('scope')).toBe(ENTRA_DEFAULT_SCOPE);
    expect(q.get('code_challenge')).toBe(params.codeChallenge);
    expect(q.get('code_challenge_method')).toBe('S256');
    expect(q.get('state')).toBe('nonce123.sigABC');
  });

  it('requests the openid profile email scope by default', () => {
    expect(ENTRA_DEFAULT_SCOPE).toBe('openid profile email');
  });

  it('percent-encodes the redirect_uri and state values', () => {
    const raw = buildAuthorizeUrl(params);
    // The raw redirect URI contains ':' and '/', which must be encoded in the query.
    expect(raw).toContain(
      'redirect_uri=https%3A%2F%2Fportal.example.edu%2Fauth%2Fcallback',
    );
    // Re-parsing must recover the exact original values.
    const q = new URL(raw).searchParams;
    expect(q.get('redirect_uri')).toBe(params.redirectUri);
    expect(q.get('state')).toBe(params.state);
  });

  it('honors a custom scope override', () => {
    const url = new URL(buildAuthorizeUrl({ ...params, scope: 'openid' }));
    expect(url.searchParams.get('scope')).toBe('openid');
  });
});
