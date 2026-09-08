/**
 * Runtime theme routes (Task 12.3).
 *
 * A Fastify plugin that wires the two request-time theming entry points:
 *
 *  - `GET /api/theme` — returns the resolved {@link ThemeTokens} as JSON, for
 *    clients that fetch tokens at load time (design.md "Theming token flow").
 *  - `GET /` — returns the minimal served-HTML shell with the theme tokens
 *    injected as `:root` CSS custom properties and the app name / logo applied
 *    (Req 8.3, 8.4). The full Live_Test_View (Tasks 14.x) replaces the shell
 *    body but reuses this injection seam.
 *
 * The theme is resolved **per request** from `process.env` via
 * `resolveBranding`, so changing a branding env var and reloading re-themes the
 * UI with NO container rebuild (Req 8.9). Any branding invalidity surfaced by
 * `resolveBranding` is forwarded to the application logger (Req 8.5–8.7), never
 * echoing secret values.
 *
 * Requirements: 8.3, 8.4, 8.9
 */

import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { resolveBranding, type BrandingEnv, type BrandingIssue } from './index.js';
import { renderHtmlShell } from './render.js';
import type { ThemeTokens } from '../types.js';

/**
 * Options for {@link themeRoutes}. `env` is injectable so tests can supply a
 * fixed branding map; it defaults to `process.env` so production resolves the
 * live environment on every request (Req 8.9).
 */
export interface ThemeRoutesOptions {
  env?: BrandingEnv;
}

/**
 * Resolve the theme for the current request, forwarding any branding
 * invalidity to the app logger (Req 8.5–8.7).
 */
function resolveForRequest(app: FastifyInstance, env: BrandingEnv): ThemeTokens {
  return resolveBranding(env, (issue: BrandingIssue) => {
    app.log.error(
      { token: issue.token, envVar: issue.envVar, reason: issue.reason },
      `Branding: ${issue.message}`,
    );
  });
}

/**
 * Fastify plugin registering the runtime theming routes.
 *
 * Register onto the app built by `buildApp`:
 *
 * ```ts
 * await app.register(themeRoutes);
 * ```
 */
export const themeRoutes: FastifyPluginAsync<ThemeRoutesOptions> = async (
  app,
  opts,
) => {
  const env: BrandingEnv = opts.env ?? (process.env as BrandingEnv);
  // Auth mode + ticket pattern for the interactive shell come from the same
  // environment. Read them via a widened view (they are not branding keys).
  const rawEnv = env as Record<string, string | undefined>;
  const authMode: 'required' | 'optional' =
    (rawEnv.AUTH_REQUIRED ?? '').trim().toLowerCase() === 'true' ? 'required' : 'optional';
  const ticketPattern = rawEnv.TICKET_PATTERN?.trim() || undefined;

  // GET /api/theme — resolved tokens as JSON (Req 8.4, 8.9).
  app.get('/api/theme', async (_request, reply) => {
    const tokens = resolveForRequest(app, env);
    reply.header('cache-control', 'no-store');
    return tokens;
  });

  // GET / — served HTML shell with theme tokens injected at render time
  // (Req 8.3, 8.4, 8.9). Minimal by design; Tasks 14.x fill in the body.
  app.get('/', async (request, reply) => {
    const tokens = resolveForRequest(app, env);
    reply.header('cache-control', 'no-store');
    reply.type('text/html');
    const authenticated =
      app.hasDecorator('sessionStore') && typeof (request as { cookies?: Record<string, string | undefined> }).cookies !== 'undefined'
        ? Boolean((request as { cookies?: Record<string, string | undefined> }).cookies?.['txst_sid'])
        : false;
    return renderHtmlShell(tokens, { authMode, authenticated, ticketPattern });
  });
};

export default themeRoutes;
