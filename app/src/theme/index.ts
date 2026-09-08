/**
 * Theme module — branding resolution.
 *
 * Owns `resolveBranding`, the pure function that turns the raw
 * Branding_Configuration environment variables into a complete, always-valid
 * {@link ThemeTokens} theme (Task 12.1). Runtime theme-token injection
 * (Task 12.3) and the property test (Task 12.2) consume this module.
 *
 * See design.md:
 *  - "6. Branding / Theming mechanism"
 *  - Property 19 — branding resolution always yields a complete valid theme
 *  - Error Handling table — "Invalid branding value" (8.5–8.7)
 *
 * Requirements: 8.1, 8.2, 8.5, 8.6, 8.7, 8.8
 */

import type { ThemeTokens } from '../types.js';

// Task 12.3 — runtime theme routes (GET / served HTML shell, GET /api/theme).
export { themeRoutes, type ThemeRoutesOptions } from './routes.js';

/**
 * The default TXST theme (Req 8.8).
 *
 * Texas State University maroon primary + gold accent, applied over the
 * SocialSentinel-derived dark "command-center" surface/text palette. Every
 * token here is a valid value, so this constant is a complete, ready-to-serve
 * theme and the fallback for any invalid or unset branding input.
 *
 *  - `colorPrimary` — TXST maroon (#501214).
 *  - `colorAccent`  — TXST gold (#FDB913), bright enough to read on dark navy.
 *  - `surface950`   — deep navy base (SocialSentinel slate-950, #020617).
 *  - `surfacePanel` — layered panel surface (SocialSentinel #0f172a).
 *  - `textPrimary`  — primary text (#f1f5f9).
 *  - `textSecondary`— secondary/muted text (#94a3b8).
 */
export const TXST_DEFAULT_THEME: Readonly<ThemeTokens> = {
  appName: 'TXST Speedtest Portal',
  logoUrl: '/assets/itac-logo.png',
  colorPrimary: '#501214',
  colorAccent: '#FDB913',
  surface950: '#020617',
  surfacePanel: '#0f172a',
  textPrimary: '#f1f5f9',
  textSecondary: '#94a3b8',
};

/** Maximum accepted length for the application name (Req 8.2). */
export const APP_NAME_MAX_LENGTH = 60;

/**
 * The subset of environment variables that drive branding (Req 8.1).
 * Modeled after `process.env`: absent variables are `undefined`.
 *
 * Mirrors the optional branding keys declared in the config schema
 * (`OPTIONAL_ENV_VARS`).
 */
export interface BrandingEnv {
  APP_NAME?: string | undefined;
  APP_LOGO_URL?: string | undefined;
  THEME_PRIMARY?: string | undefined;
  THEME_ACCENT?: string | undefined;
  THEME_SURFACE_950?: string | undefined;
  THEME_SURFACE_PANEL?: string | undefined;
  THEME_TEXT_PRIMARY?: string | undefined;
  THEME_TEXT_SECONDARY?: string | undefined;
}

/**
 * A single branding invalidity, reported to the caller-supplied logger so the
 * "log the specific invalidity" concern (Req 8.5–8.7) stays out of this pure
 * function.
 */
export interface BrandingIssue {
  /**
   * The theme token whose input was invalid or unset and was therefore
   * replaced by its TXST default.
   */
  token: keyof ThemeTokens;
  /** The environment variable that supplied the (invalid/unset) value. */
  envVar: keyof BrandingEnv;
  /** The reason the value was rejected. */
  reason: 'unset' | 'invalid';
  /** A human-readable message suitable for logging. */
  message: string;
}

/**
 * Collector for branding invalidities. `resolveBranding` accepts an optional
 * collector so it remains a pure function: instead of logging directly, it
 * reports each issue here. Startup / theme-injection wiring passes a collector
 * that forwards to the application logger (Req 8.5–8.7).
 */
export type BrandingIssueCollector = (issue: BrandingIssue) => void;

/**
 * A color role token and the env var that supplies it. Used to drive uniform
 * validation across the palette roles.
 */
interface ColorRole {
  token: Extract<
    keyof ThemeTokens,
    | 'colorPrimary'
    | 'colorAccent'
    | 'surface950'
    | 'surfacePanel'
    | 'textPrimary'
    | 'textSecondary'
  >;
  envVar: keyof BrandingEnv;
}

/** The color palette roles, in a stable order for reporting. */
const COLOR_ROLES: readonly ColorRole[] = [
  { token: 'colorPrimary', envVar: 'THEME_PRIMARY' },
  { token: 'colorAccent', envVar: 'THEME_ACCENT' },
  { token: 'surface950', envVar: 'THEME_SURFACE_950' },
  { token: 'surfacePanel', envVar: 'THEME_SURFACE_PANEL' },
  { token: 'textPrimary', envVar: 'THEME_TEXT_PRIMARY' },
  { token: 'textSecondary', envVar: 'THEME_TEXT_SECONDARY' },
];

/**
 * Matches a CSS hex color: `#RGB`, `#RGBA`, `#RRGGBB`, or `#RRGGBBAA`.
 * Anchored so the entire value must be a hex color, not merely contain one.
 */
const HEX_COLOR = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

/**
 * Returns `true` iff a raw env value is present and non-empty.
 * Whitespace-only values are treated as unset (consistent with `validateEnv`).
 */
function isPresent(value: string | undefined): value is string {
  return value !== undefined && value.trim() !== '';
}

/**
 * Returns `true` iff `value` is a valid CSS hex color once trimmed.
 */
function isValidColor(value: string): boolean {
  return HEX_COLOR.test(value.trim());
}

/**
 * Resolve the Branding_Configuration into a complete, always-valid theme.
 *
 * Pure function: it reads only its arguments and returns a value. The optional
 * `onIssue` collector is invoked for each token that had to fall back to its
 * TXST default (unset or invalid), which keeps the "log the specific
 * invalidity" concern (Req 8.5–8.7) testable and side-effect-free here.
 *
 * Resolution rules (Property 19):
 *  - `appName`: preserved iff present and at most {@link APP_NAME_MAX_LENGTH}
 *    (60) characters; otherwise the default name (Req 8.2, 8.5).
 *  - `logoUrl`: preserved iff present and non-empty; otherwise the default
 *    logo (Req 8.6).
 *  - color palette roles: each preserved iff present and a valid CSS hex
 *    color; otherwise the corresponding TXST default (Req 8.7).
 *  - any unset value falls back to the default TXST theme (Req 8.8).
 *
 * The return value is therefore always a complete {@link ThemeTokens} in which
 * every token is valid.
 *
 * @param env     The branding environment variables (may be empty/partial).
 * @param onIssue Optional collector notified of each invalid/unset token.
 * @returns A complete, valid theme.
 */
export function resolveBranding(
  env: BrandingEnv,
  onIssue?: BrandingIssueCollector,
): ThemeTokens {
  const report = (issue: BrandingIssue): void => {
    if (onIssue) onIssue(issue);
  };

  // Application name (Req 8.2, 8.5).
  let appName = TXST_DEFAULT_THEME.appName;
  if (!isPresent(env.APP_NAME)) {
    report({
      token: 'appName',
      envVar: 'APP_NAME',
      reason: 'unset',
      message:
        'APP_NAME is not set; applying the default application name.',
    });
  } else if (env.APP_NAME.length > APP_NAME_MAX_LENGTH) {
    report({
      token: 'appName',
      envVar: 'APP_NAME',
      reason: 'invalid',
      message: `APP_NAME exceeds ${APP_NAME_MAX_LENGTH} characters (was ${env.APP_NAME.length}); applying the default application name.`,
    });
  } else {
    appName = env.APP_NAME;
  }

  // Logo reference (Req 8.6).
  let logoUrl = TXST_DEFAULT_THEME.logoUrl;
  if (!isPresent(env.APP_LOGO_URL)) {
    report({
      token: 'logoUrl',
      envVar: 'APP_LOGO_URL',
      reason: 'unset',
      message: 'APP_LOGO_URL is not set; applying the default logo.',
    });
  } else {
    logoUrl = env.APP_LOGO_URL.trim();
  }

  // Color palette roles (Req 8.7).
  const colors = {} as Record<ColorRole['token'], string>;
  for (const { token, envVar } of COLOR_ROLES) {
    const raw = env[envVar];
    if (!isPresent(raw)) {
      colors[token] = TXST_DEFAULT_THEME[token];
      report({
        token,
        envVar,
        reason: 'unset',
        message: `${envVar} is not set; applying the default ${token} color.`,
      });
    } else if (!isValidColor(raw)) {
      colors[token] = TXST_DEFAULT_THEME[token];
      report({
        token,
        envVar,
        reason: 'invalid',
        message: `${envVar} is not a valid CSS hex color ("${raw}"); applying the default ${token} color.`,
      });
    } else {
      colors[token] = raw.trim();
    }
  }

  return {
    appName,
    logoUrl,
    colorPrimary: colors.colorPrimary,
    colorAccent: colors.colorAccent,
    surface950: colors.surface950,
    surfacePanel: colors.surfacePanel,
    textPrimary: colors.textPrimary,
    textSecondary: colors.textSecondary,
  };
}
