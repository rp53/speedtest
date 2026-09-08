/**
 * Entra authorize-URL construction (Task 8.1).
 *
 * A single pure function, {@link buildAuthorizeUrl}, that assembles the Microsoft
 * Entra v2.0 authorization endpoint URL for the Authorization Code + PKCE flow:
 *
 *   https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize
 *     ?client_id=...&redirect_uri=...&response_type=code
 *     &scope=openid profile email&code_challenge=...
 *     &code_challenge_method=S256&state=...
 *
 * Kept pure and free of I/O so the exact query-parameter set can be asserted in
 * unit tests (design.md "4. Entra OAuth / OIDC flow"; Req 5.1).
 *
 * Requirements: 5.1, 5.2, 5.10
 */

/** Microsoft identity platform host for the OIDC authorize/token endpoints. */
export const ENTRA_LOGIN_HOST = 'https://login.microsoftonline.com';

/** OIDC scopes requested at login: id_token + the UPN/email + display-name claims (Req 5.3). */
export const ENTRA_DEFAULT_SCOPE = 'openid profile email';

/** Inputs required to build the authorize redirect. */
export interface AuthorizeUrlParams {
  /** Entra directory (tenant) id. */
  tenantId: string;
  /** Entra application (client) id. */
  clientId: string;
  /** Redirect URI registered for the callback. */
  redirectUri: string;
  /** The S256 PKCE code_challenge (from `deriveCodeChallenge`). */
  codeChallenge: string;
  /** The signed, single-use CSRF state token (from `signState`). */
  state: string;
  /** OIDC scope; defaults to {@link ENTRA_DEFAULT_SCOPE}. */
  scope?: string;
}

/**
 * Build the Entra v2.0 authorize URL for an auth-code + PKCE login.
 *
 * The tenant id is path-encoded; every query parameter is added via
 * `URLSearchParams` so values (redirect URI, challenge, state) are correctly
 * percent-encoded. Uses `response_type=code` and `code_challenge_method=S256`
 * per the PKCE flow.
 *
 * @param params The authorize parameters.
 * @returns The fully-qualified authorize URL as a string.
 */
export function buildAuthorizeUrl(params: AuthorizeUrlParams): string {
  const { tenantId, clientId, redirectUri, codeChallenge, state } = params;
  const scope = params.scope ?? ENTRA_DEFAULT_SCOPE;

  const url = new URL(
    `${ENTRA_LOGIN_HOST}/${encodeURIComponent(tenantId)}/oauth2/v2.0/authorize`,
  );

  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', scope);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('state', state);

  return url.toString();
}
