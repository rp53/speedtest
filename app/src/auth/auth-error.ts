/**
 * User-facing authentication error surface (Task 8.3).
 *
 * When authentication fails, Req 5.4 / 5.6 require the Portal to *show an
 * authentication error* while establishing **no** session. The callback route
 * (Task 8.2) previously short-circuited those paths to a bare JSON `401`, which
 * is not a user-facing error page. This module provides:
 *
 *  - {@link AuthErrorReason} — the distinct failure causes the callback and the
 *    gating guard can surface.
 *  - {@link renderAuthErrorPage} — a small, themed HTML error page (dark
 *    "command-center" surface consistent with the TXST default theme) that a
 *    browser renders as a page, not raw JSON. Self-contained inline styles so
 *    it renders even before any theme endpoint is available.
 *  - {@link sendAuthError} — a Fastify reply helper that content-negotiates:
 *    HTML clients get the rendered page; API/JSON clients get a
 *    `{ error }` body. Both carry the appropriate status code and, critically,
 *    **set no session cookie** (the caller must not have established a session).
 *
 * Keeping this separate from the callback route lets both the callback failure
 * paths and the {@link requireAuth} gating guard surface a consistent error.
 *
 * Requirements: 5.4, 5.6
 */

import type { FastifyReply, FastifyRequest } from 'fastify';

/**
 * Distinct authentication-failure causes.
 *
 *  - `invalid_request`     — the callback was hit without the required params.
 *  - `invalid_state`       — the CSRF `state` was forged, tampered, or replayed.
 *  - `auth_failed`         — the Auth_Provider exchange failed (Req 5.6).
 *  - `missing_attributes`  — the token lacked required User_Attributes (Req 5.4).
 *  - `authentication_required` — a gated view was requested without a valid
 *    session (Req 5.6, gating denial).
 */
export type AuthErrorReason =
  | 'invalid_request'
  | 'invalid_state'
  | 'auth_failed'
  | 'missing_attributes'
  | 'authentication_required';

/** Human-readable title + message for each reason, shown on the error page. */
const REASON_COPY: Record<AuthErrorReason, { title: string; message: string }> = {
  invalid_request: {
    title: 'Sign-in could not be completed',
    message:
      'The sign-in response was missing required information. Please start sign-in again.',
  },
  invalid_state: {
    title: 'Sign-in could not be verified',
    message:
      'We could not verify this sign-in request. This can happen if the link was reused or expired. Please start sign-in again.',
  },
  auth_failed: {
    title: 'Authentication failed',
    message:
      'We could not sign you in with your university account. No session was created. Please try signing in again.',
  },
  missing_attributes: {
    title: 'Authentication failed',
    message:
      'Your account did not provide the information required to sign in. No session was created. Please contact support if this continues.',
  },
  authentication_required: {
    title: 'Sign-in required',
    message: 'You must sign in with your university account to view this page.',
  },
};

/** HTTP status paired with each reason. */
const REASON_STATUS: Record<AuthErrorReason, number> = {
  invalid_request: 400,
  invalid_state: 401,
  auth_failed: 401,
  missing_attributes: 401,
  authentication_required: 401,
};

/** Minimal HTML-escaping for interpolated text. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Render a self-contained, themed HTML authentication-error page.
 *
 * The page uses the TXST default command-center palette inline (deep navy
 * surface, maroon/gold accents) so it renders correctly without depending on
 * the runtime theme endpoint. It offers a link back to `GET /auth/login` so the
 * user can retry sign-in. The `data-auth-error` attribute carries the machine
 * reason for tests/automation.
 *
 * @param reason The authentication-failure cause.
 * @returns A complete HTML document string.
 */
export function renderAuthErrorPage(reason: AuthErrorReason): string {
  const { title, message } = REASON_COPY[reason];
  return `<!DOCTYPE html>
<html lang="en" data-auth-error="${escapeHtml(reason)}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
  :root {
    --surface-950: #020617;
    --surface-panel: #0f172a;
    --color-primary: #501214;
    --color-accent: #FDB913;
    --text-primary: #f1f5f9;
    --text-secondary: #94a3b8;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--surface-950);
    color: var(--text-primary);
    font-family: Inter, system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
    padding: 1.5rem;
  }
  .panel {
    max-width: 30rem;
    width: 100%;
    background: var(--surface-panel);
    border: 1px solid #1e293b;
    border-radius: 0.75rem;
    padding: 2rem;
    box-shadow: 0 10px 40px rgba(0, 0, 0, 0.4);
  }
  .badge {
    display: inline-block;
    font-size: 10px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--color-accent);
    border: 1px solid rgba(253, 185, 19, 0.4);
    border-radius: 999px;
    padding: 0.25rem 0.6rem;
    margin-bottom: 1rem;
  }
  h1 { font-size: 1.4rem; margin: 0 0 0.75rem; }
  p { color: var(--text-secondary); line-height: 1.5; margin: 0 0 1.5rem; }
  a.retry {
    display: inline-block;
    background: var(--color-primary);
    color: var(--text-primary);
    text-decoration: none;
    padding: 0.65rem 1.1rem;
    border-radius: 0.5rem;
    border: 1px solid var(--color-accent);
    min-height: 44px;
    min-width: 44px;
    line-height: 1.6;
  }
  a.retry:hover { border-color: var(--color-accent); }
</style>
</head>
<body>
  <main class="panel" role="alert">
    <span class="badge">Authentication</span>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
    <a class="retry" href="/auth/login">Sign in again</a>
  </main>
</body>
</html>`;
}

/**
 * Decide whether the requesting client prefers an HTML response.
 *
 * Browsers navigating to a page send `Accept: text/html,...`; API/`fetch`
 * callers typically send `application/json` or `* /*`. We surface the HTML
 * error page to browsers and a JSON `{ error }` body to API clients.
 */
function prefersHtml(request: FastifyRequest): boolean {
  const accept = request.headers.accept;
  if (typeof accept !== 'string') {
    return false;
  }
  const html = accept.indexOf('text/html');
  if (html === -1) {
    return false;
  }
  const json = accept.indexOf('application/json');
  // Prefer HTML unless JSON is explicitly ranked ahead of it.
  return json === -1 || html < json;
}

/**
 * Send an authentication error on `reply`, establishing **no** session.
 *
 * Content-negotiates: HTML clients receive {@link renderAuthErrorPage}; other
 * clients receive `{ error: <reason> }`. The status code follows
 * {@link REASON_STATUS}. This helper never sets a session cookie — it is only
 * called on paths where no session was (or should be) established (Req 5.4,
 * 5.6).
 *
 * @param request The incoming request (for content negotiation).
 * @param reply   The reply to write to.
 * @param reason  The authentication-failure cause.
 * @returns The `reply`, for `return reply`-style handlers.
 */
export function sendAuthError(
  request: FastifyRequest,
  reply: FastifyReply,
  reason: AuthErrorReason,
): FastifyReply {
  const status = REASON_STATUS[reason];
  if (prefersHtml(request)) {
    return reply
      .code(status)
      .header('content-type', 'text/html; charset=utf-8')
      .send(renderAuthErrorPage(reason));
  }
  return reply.code(status).send({ error: reason });
}
