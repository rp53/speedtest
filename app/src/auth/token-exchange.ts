/**
 * Entra token exchange for the OIDC callback (Task 8.2).
 *
 * The callback trades the authorization `code` (plus the PKCE `code_verifier`
 * stored server-side at login) for tokens by POSTing an
 * `application/x-www-form-urlencoded` body to the Entra v2.0 token endpoint:
 *
 *   POST https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token
 *     grant_type=authorization_code&code=...&code_verifier=...
 *     &client_id=...&redirect_uri=...
 *
 * (design.md "4. Entra OAuth / OIDC flow"; Req 5.3.)
 *
 * The network call is isolated behind the {@link TokenExchange} seam so the
 * callback route can be exercised with `app.inject` against an injected stub
 * (no live network). {@link createFetchTokenExchange} is the production
 * implementation over `fetch`; tests inject a fake.
 *
 * Requirements: 5.3
 */

import { ENTRA_LOGIN_HOST } from './authorize-url.js';
import type { EntraConfig } from './config.js';

/** Inputs to a token exchange: the callback `code` and the stored PKCE verifier. */
export interface TokenExchangeParams {
  /** The authorization code returned to the callback. */
  code: string;
  /** The PKCE code_verifier retrieved from the server-side store. */
  codeVerifier: string;
}

/** The token-endpoint response fields this flow consumes. */
export interface TokenResponse {
  /** The OIDC id_token (JWS compact serialization). */
  id_token: string;
  /** The access token, if issued. */
  access_token?: string | undefined;
  /** The refresh token, if issued. */
  refresh_token?: string | undefined;
  /** Token type (e.g. "Bearer"). */
  token_type?: string | undefined;
  /** Lifetime in seconds. */
  expires_in?: number | undefined;
}

/**
 * The injectable seam the callback depends on to exchange a code for tokens.
 *
 * Resolves to a {@link TokenResponse} on success. Implementations reject (throw)
 * when the exchange fails (non-2xx, transport error, or a token-endpoint
 * error payload); the callback treats a rejection as an authentication failure
 * (the detailed denial semantics are Task 8.3, Req 5.6).
 */
export type TokenExchange = (params: TokenExchangeParams) => Promise<TokenResponse>;

/** Build the Entra v2.0 token endpoint URL for a tenant. */
export function tokenEndpoint(tenantId: string): string {
  return `${ENTRA_LOGIN_HOST}/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`;
}

/** The minimal `fetch` shape this module needs; lets tests pass a fake. */
export type FetchLike = (
  input: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
  },
) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
  text: () => Promise<string>;
}>;

/**
 * Create the production {@link TokenExchange} over `fetch`.
 *
 * POSTs the URL-encoded `authorization_code` grant to the tenant's token
 * endpoint and returns the parsed {@link TokenResponse}. Throws when the HTTP
 * response is non-2xx, when the body is not valid JSON, or when it lacks an
 * `id_token` — surfacing an authentication failure to the callback.
 *
 * @param config     Resolved Entra config (client id, tenant, redirect URI).
 * @param fetchImpl  The fetch implementation; defaults to the global `fetch`.
 * @returns A {@link TokenExchange} bound to `config`.
 */
export function createFetchTokenExchange(
  config: EntraConfig,
  fetchImpl: FetchLike = globalThis.fetch as unknown as FetchLike,
): TokenExchange {
  const endpoint = tokenEndpoint(config.tenantId);
  return async ({ code, codeVerifier }: TokenExchangeParams): Promise<TokenResponse> => {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      code_verifier: codeVerifier,
      client_id: config.clientId,
      redirect_uri: config.redirectUri,
    }).toString();

    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`Entra token exchange failed with status ${res.status}: ${detail}`);
    }

    const parsed = (await res.json()) as Partial<TokenResponse> | null;
    if (parsed === null || typeof parsed !== 'object' || typeof parsed.id_token !== 'string') {
      throw new Error('Entra token exchange response did not include an id_token.');
    }
    return {
      id_token: parsed.id_token,
      access_token: parsed.access_token,
      refresh_token: parsed.refresh_token,
      token_type: parsed.token_type,
      expires_in: parsed.expires_in,
    };
  };
}
