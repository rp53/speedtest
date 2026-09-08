/**
 * Runtime theme-token rendering (Task 12.3).
 *
 * Pure helpers that turn a resolved {@link ThemeTokens} theme into the HTML
 * artifacts served at request time:
 *
 *  - {@link renderThemeStyleBlock} — an inline `<style>` block declaring the
 *    theme's CSS custom properties on `:root`.
 *  - {@link renderHtmlShell} — a minimal served-HTML shell that embeds that
 *    style block, the application name (title + heading), and the logo.
 *
 * Because these read only their arguments (the theme is resolved per request
 * from `process.env` by the route layer), a re-theme via environment variables
 * takes effect on the next page load with NO container rebuild (Req 8.9). The
 * full Live_Test_View (Tasks 14.x) replaces the shell body but reuses the same
 * injection seam — the `:root` custom properties and the `data-app-name` /
 * logo anchors established here.
 *
 * See design.md:
 *  - "6. Branding / Theming mechanism"
 *  - "Theming token flow (Req 8, 10.6)"
 *
 * Requirements: 8.3, 8.4, 8.9
 */

import type { ThemeTokens } from '../types.js';

/**
 * The CSS custom properties injected onto `:root`, paired with the
 * {@link ThemeTokens} field that supplies each. This is the canonical map the
 * UI (Tasks 14.x) reads from, so both the injected `<style>` block and any
 * component styling agree on the variable names.
 *
 * Kept in a stable, documented order so the rendered output is deterministic
 * (testable) and diff-friendly.
 */
export const CSS_VARIABLE_MAP: ReadonlyArray<{
  /** The CSS custom property name, including the leading `--`. */
  cssVar: string;
  /** The theme token that supplies the value. */
  token: keyof ThemeTokens;
}> = [
  { cssVar: '--color-primary', token: 'colorPrimary' },
  { cssVar: '--color-accent', token: 'colorAccent' },
  { cssVar: '--surface-950', token: 'surface950' },
  { cssVar: '--surface-panel', token: 'surfacePanel' },
  { cssVar: '--text-primary', token: 'textPrimary' },
  { cssVar: '--text-secondary', token: 'textSecondary' },
];

/**
 * Escape a string for safe interpolation into HTML text/attribute contexts.
 *
 * The branding values are operator-controlled (env vars), but they still flow
 * into served HTML, so we escape defensively: an operator-supplied `APP_NAME`
 * or `APP_LOGO_URL` must never be able to break out of its context and inject
 * markup. Handles the five significant characters `& < > " '`.
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Escape a string for safe interpolation inside a CSS declaration value.
 *
 * Resolved color tokens are already validated hex (see `resolveBranding`), but
 * this helper is defensive so the seam is safe even if a caller passes an
 * unvalidated token. It strips the characters that could terminate the
 * declaration, rule, or `<style>` element (`;`, `{`, `}`, `<`, `>`), rather
 * than encoding them, since none are meaningful inside a CSS custom-property
 * color value.
 */
export function escapeCssValue(value: string): string {
  return value.replace(/[;{}<>]/g, '');
}

/**
 * Render the inline `<style>` block that declares the theme's CSS custom
 * properties on `:root`.
 *
 * The output is a complete `<style>` element, e.g.:
 *
 * ```html
 * <style id="txst-theme-tokens">:root {
 *   --color-primary: #501214;
 *   ...
 * }</style>
 * ```
 *
 * Every entry in {@link CSS_VARIABLE_MAP} is emitted, so the block always
 * defines the full token set the UI expects (Req 8.4). Values are passed
 * through {@link escapeCssValue} defensively.
 *
 * @param tokens A resolved, complete theme.
 * @returns A `<style>` element string embedding the theme tokens.
 */
export function renderThemeStyleBlock(tokens: ThemeTokens): string {
  const declarations = CSS_VARIABLE_MAP.map(
    ({ cssVar, token }) => `  ${cssVar}: ${escapeCssValue(tokens[token])};`,
  ).join('\n');

  return `<style id="txst-theme-tokens">:root {\n${declarations}\n}</style>`;
}

/**
 * Render the minimal served-HTML shell for the portal.
 *
 * This is intentionally minimal — the full Live_Test_View is Tasks 14.x — but
 * it establishes the injection seam those tasks build on:
 *
 *  - the resolved theme tokens are embedded as `:root` CSS custom properties
 *    via {@link renderThemeStyleBlock} (Req 8.4, 8.9);
 *  - the application name is applied to both the document `<title>` and a
 *    visible heading (Req 8.3);
 *  - the logo is rendered as an `<img>` whose `src` is the resolved logo URL
 *    (Req 8.3);
 *  - a `#app` mount point and a `data-app-name` anchor are provided for the UI
 *    to hydrate into.
 *
 * All interpolated branding values are HTML-escaped via {@link escapeHtml}.
 *
 * @param tokens A resolved, complete theme.
 * @returns A full HTML document string with the theme injected at render time.
 */
/**
 * Runtime options controlling the interactive shell. All optional so the
 * minimal-shell callers/tests (`renderHtmlShell(tokens)`) are unaffected.
 */
export interface ShellOptions {
  /** Authentication mode ('required' gates Start behind sign-in). */
  authMode?: 'required' | 'optional';
  /** Whether the current request is authenticated. */
  authenticated?: boolean;
  /** Configured Ticket_Number pattern (client-side validation mirror). */
  ticketPattern?: string;
}

export function renderHtmlShell(
  tokens: ThemeTokens,
  options: ShellOptions = {},
): string {
  const appName = escapeHtml(tokens.appName);
  const logoUrl = escapeHtml(tokens.logoUrl);
  const styleBlock = renderThemeStyleBlock(tokens);
  const authMode = options.authMode === 'required' ? 'required' : 'optional';
  const authenticated = options.authenticated === true ? 'true' : 'false';
  const ticketPattern = options.ticketPattern ? escapeHtml(options.ticketPattern) : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${appName}</title>
  ${styleBlock}
  <style>
    body {
      margin: 0;
      background: var(--surface-950);
      color: var(--text-primary);
      font-family: Inter, system-ui, -apple-system, sans-serif;
    }
    .app-header {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      padding: 1rem 1.5rem;
      background: var(--surface-panel);
      border-bottom: 1px solid var(--color-primary);
    }
    /* The ITAC logo is dark artwork on a transparent background, so it sits on
       a light chip to stay legible against the dark navy header. The chip
       background is a neutral near-white (not a theme token) purely so dark
       artwork reads; all other colors come from the injected :root tokens. */
    .app-logo-chip {
      display: inline-flex;
      align-items: center;
      background: #fff;
      padding: 6px 10px;
      border-radius: 8px;
      box-sizing: content-box;
    }
    .app-logo { height: 2rem; width: auto; display: block; }
    .app-title { font-size: 1.125rem; font-weight: 600; margin: 0; }
    .app-accent { color: var(--color-accent); }
  </style>
  <link rel="stylesheet" href="/public/app/pre-test.css" />
  <link rel="stylesheet" href="/public/app/live-view.css" />
  <link rel="stylesheet" href="/public/app/responsive.css" />
</head>
<body data-app-name="${appName}">
  <header class="app-header">
    <span class="app-logo-chip">
      <img class="app-logo" src="${logoUrl}" alt="${appName} logo" />
    </span>
    <h1 class="app-title">${appName}<span class="app-accent"> ·</span></h1>
  </header>
  <main
    id="app"
    data-pretest="true"
    data-auth-mode="${authMode}"
    data-authenticated="${authenticated}"
    data-ticket-pattern="${ticketPattern}"
  ></main>

  <!-- Measurement engine: LibreSpeed client + patched worker + TXST wrapper.
       speedtest.js must load before txst-engine.js (which extends it). The
       worker (speedtest_worker.js) is fetched by speedtest.js relative to
       /public/engine/. -->
  <script src="/public/engine/speedtest.js"></script>
  <script src="/public/engine/txst-engine.js"></script>

  <!-- UI modules (each exposes a window.* global). -->
  <script src="/public/app/pre-test.js"></script>
  <script src="/public/app/live-view.js"></script>
  <script src="/public/app/completion.js"></script>

  <!-- Production glue: ties pretest:start -> engine + live view + completion. -->
  <script src="/public/app/bootstrap.js"></script>
</body>
</html>`;
}
