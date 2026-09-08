import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  resolveBranding,
  TXST_DEFAULT_THEME,
  APP_NAME_MAX_LENGTH,
  type BrandingEnv,
} from './index.js';
import type { ThemeTokens } from '../types.js';

/**
 * Property-based test for branding resolution (Task 12.2).
 *
 * One property, minimum 100 iterations, tagged with the corresponding
 * correctness property from design.md. Requirements: 8.2, 8.5, 8.6, 8.7,
 * 8.8, 10.6.
 */

const RUNS = 200;

/** Anchored CSS hex matcher, mirroring the module's HEX_COLOR contract. */
const HEX_COLOR = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

/** The color roles and the env var that supplies each (stable order). */
const COLOR_ROLES: ReadonlyArray<{
  token: keyof ThemeTokens;
  envVar: keyof BrandingEnv;
}> = [
  { token: 'colorPrimary', envVar: 'THEME_PRIMARY' },
  { token: 'colorAccent', envVar: 'THEME_ACCENT' },
  { token: 'surface950', envVar: 'THEME_SURFACE_950' },
  { token: 'surfacePanel', envVar: 'THEME_SURFACE_PANEL' },
  { token: 'textPrimary', envVar: 'THEME_TEXT_PRIMARY' },
  { token: 'textSecondary', envVar: 'THEME_TEXT_SECONDARY' },
];

/** Whitespace-only strings are treated as unset. */
const whitespaceArb = fc
  .array(fc.constantFrom(' ', '\t', '\n', '\r', '\f', '\v'), {
    minLength: 1,
    maxLength: 6,
  })
  .map((chars) => chars.join(''));

/**
 * A raw env value in one of the states we want to explore:
 *  - undefined (unset)
 *  - '' (empty)
 *  - whitespace only (treated as unset)
 *  - an arbitrary string (usually invalid as a color)
 */
const rawValueArb: fc.Arbitrary<string | undefined> = fc.oneof(
  fc.constant(undefined),
  fc.constant(''),
  whitespaceArb,
  fc.string({ minLength: 0, maxLength: 120 }),
);

/** Valid CSS hex colors (each of the four accepted lengths). */
const validHexArb: fc.Arbitrary<string> = fc
  .oneof(
    fc.hexaString({ minLength: 3, maxLength: 3 }),
    fc.hexaString({ minLength: 4, maxLength: 4 }),
    fc.hexaString({ minLength: 6, maxLength: 6 }),
    fc.hexaString({ minLength: 8, maxLength: 8 }),
  )
  .map((h) => `#${h}`);

/** A color env value: either a valid hex, or one of the raw (mostly invalid) states. */
const colorValueArb: fc.Arbitrary<string | undefined> = fc.oneof(
  validHexArb,
  // Occasionally wrap a valid hex in surrounding whitespace so the trim path
  // is exercised (the module trims before validating).
  validHexArb.map((h) => `  ${h}  `),
  rawValueArb,
);

/** Present-and-non-empty check, mirroring the module's isPresent. */
function isPresent(value: string | undefined): value is string {
  return value !== undefined && value.trim() !== '';
}

describe('branding resolution property', () => {
  // Feature: txst-speedtest-portal, Property 19: Branding resolution always yields a complete valid theme
  it('resolveBranding yields a complete valid theme: valid inputs preserved, invalid/unset replaced by TXST defaults', () => {
    fc.assert(
      fc.property(
        // appName: sometimes valid-length, sometimes over the 60-char limit,
        // plus the raw states (unset/empty/whitespace/arbitrary).
        fc.oneof(
          fc.constant(undefined),
          fc.constant(''),
          whitespaceArb,
          fc.string({ minLength: 0, maxLength: APP_NAME_MAX_LENGTH }),
          fc.string({ minLength: APP_NAME_MAX_LENGTH + 1, maxLength: 120 }),
        ),
        // logoUrl: raw states + some plausible non-empty URLs.
        fc.oneof(
          rawValueArb,
          fc.constantFrom(
            '/assets/logo.png',
            'https://example.edu/logo.svg',
            '  /trim-me.svg  ',
          ),
        ),
        colorValueArb,
        colorValueArb,
        colorValueArb,
        colorValueArb,
        colorValueArb,
        colorValueArb,
        (appNameRaw, logoRaw, c0, c1, c2, c3, c4, c5) => {
          const colorRaws = [c0, c1, c2, c3, c4, c5];
          const env: BrandingEnv = {
            APP_NAME: appNameRaw,
            APP_LOGO_URL: logoRaw,
            THEME_PRIMARY: colorRaws[0],
            THEME_ACCENT: colorRaws[1],
            THEME_SURFACE_950: colorRaws[2],
            THEME_SURFACE_PANEL: colorRaws[3],
            THEME_TEXT_PRIMARY: colorRaws[4],
            THEME_TEXT_SECONDARY: colorRaws[5],
          };

          const theme = resolveBranding(env);

          // --- Completeness / validity of every token ---
          expect(typeof theme.appName).toBe('string');
          expect(theme.appName.length).toBeGreaterThan(0);
          expect(theme.appName.length).toBeLessThanOrEqual(APP_NAME_MAX_LENGTH);

          expect(typeof theme.logoUrl).toBe('string');
          expect(theme.logoUrl.length).toBeGreaterThan(0);

          for (const { token } of COLOR_ROLES) {
            expect(theme[token]).toMatch(HEX_COLOR);
          }

          // --- Preservation / fallback, computed independently ---

          // appName: preserved iff present AND length <= 60.
          if (isPresent(appNameRaw) && appNameRaw.length <= APP_NAME_MAX_LENGTH) {
            expect(theme.appName).toBe(appNameRaw);
          } else {
            expect(theme.appName).toBe(TXST_DEFAULT_THEME.appName);
          }

          // logoUrl: preserved (trimmed) iff present/non-empty.
          if (isPresent(logoRaw)) {
            expect(theme.logoUrl).toBe(logoRaw.trim());
          } else {
            expect(theme.logoUrl).toBe(TXST_DEFAULT_THEME.logoUrl);
          }

          // each color: preserved (trimmed) iff present AND valid hex.
          COLOR_ROLES.forEach(({ token }, i) => {
            const raw = colorRaws[i];
            const trimmed = raw?.trim() ?? '';
            if (isPresent(raw) && HEX_COLOR.test(trimmed)) {
              expect(theme[token]).toBe(trimmed);
            } else {
              expect(theme[token]).toBe(TXST_DEFAULT_THEME[token]);
            }
          });
        },
      ),
      { numRuns: RUNS },
    );
  });
});
