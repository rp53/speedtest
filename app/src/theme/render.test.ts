import { describe, it, expect } from 'vitest';
import {
  renderThemeStyleBlock,
  renderHtmlShell,
  escapeHtml,
  escapeCssValue,
  CSS_VARIABLE_MAP,
} from './render.js';
import { TXST_DEFAULT_THEME } from './index.js';
import type { ThemeTokens } from '../types.js';

/**
 * Unit tests for runtime theme-token rendering (Task 12.3).
 *
 * Cover the style-block rendering (all tokens present, correct CSS var names)
 * and the escaping of operator-supplied branding values. Requirements: 8.3,
 * 8.4, 8.9.
 */

const CUSTOM_THEME: ThemeTokens = {
  appName: 'Campus Net Test',
  logoUrl: '/assets/campus-logo.svg',
  colorPrimary: '#123456',
  colorAccent: '#abcdef',
  surface950: '#020617',
  surfacePanel: '#0f172a',
  textPrimary: '#f1f5f9',
  textSecondary: '#94a3b8',
};

describe('renderThemeStyleBlock', () => {
  it('emits every CSS custom property with its resolved token value', () => {
    const block = renderThemeStyleBlock(CUSTOM_THEME);

    expect(block).toContain('--color-primary: #123456;');
    expect(block).toContain('--color-accent: #abcdef;');
    expect(block).toContain('--surface-950: #020617;');
    expect(block).toContain('--surface-panel: #0f172a;');
    expect(block).toContain('--text-primary: #f1f5f9;');
    expect(block).toContain('--text-secondary: #94a3b8;');
  });

  it('declares the properties on :root inside a <style> element', () => {
    const block = renderThemeStyleBlock(CUSTOM_THEME);
    expect(block).toMatch(/^<style id="txst-theme-tokens">:root \{/);
    expect(block.trimEnd()).toMatch(/\}<\/style>$/);
  });

  it('emits exactly the six variables declared in CSS_VARIABLE_MAP', () => {
    expect(CSS_VARIABLE_MAP).toHaveLength(6);
    const block = renderThemeStyleBlock(CUSTOM_THEME);
    for (const { cssVar } of CSS_VARIABLE_MAP) {
      expect(block).toContain(`${cssVar}: `);
    }
  });

  it('renders the default TXST theme values', () => {
    const block = renderThemeStyleBlock(TXST_DEFAULT_THEME);
    expect(block).toContain(`--color-primary: ${TXST_DEFAULT_THEME.colorPrimary};`);
    expect(block).toContain(`--color-accent: ${TXST_DEFAULT_THEME.colorAccent};`);
  });

  it('strips characters so an injected value cannot break out of the declaration', () => {
    const malicious: ThemeTokens = {
      ...CUSTOM_THEME,
      colorPrimary: '#123;}</style><script>alert(1)</script>',
    };
    const block = renderThemeStyleBlock(malicious);

    // Exactly one <style> element: the injected value produced no extra
    // opening/closing tag (its `<`/`>` were stripped).
    expect(block.match(/<\/style>/g)).toHaveLength(1);
    expect(block).not.toContain('<script>');
    // The injected value contributes no `}` (rule terminator) or `;`
    // (declaration terminator), so it cannot inject a new rule/declaration.
    const injected = block
      .split('--color-primary: ')[1]!
      .split('\n')[0]!;
    expect(injected).not.toContain('}');
    expect(injected).not.toContain('<');
    expect(injected).not.toContain('>');
    expect(injected).toBe('#123/stylescriptalert(1)/script;');
  });
});

describe('renderHtmlShell', () => {
  it('applies the app name to the title and a visible heading', () => {
    const html = renderHtmlShell(CUSTOM_THEME);
    expect(html).toContain('<title>Campus Net Test</title>');
    expect(html).toContain('Campus Net Test');
    expect(html).toContain('data-app-name="Campus Net Test"');
  });

  it('renders the logo as an img with the resolved logo URL', () => {
    const html = renderHtmlShell(CUSTOM_THEME);
    expect(html).toContain('src="/assets/campus-logo.svg"');
    expect(html).toContain('alt="Campus Net Test logo"');
  });

  it('embeds the injected theme style block with all tokens', () => {
    const html = renderHtmlShell(CUSTOM_THEME);
    expect(html).toContain('<style id="txst-theme-tokens">');
    expect(html).toContain('--color-primary: #123456;');
    expect(html).toContain('--text-secondary: #94a3b8;');
  });

  it('provides the #app mount point for the Live_Test_View', () => {
    const html = renderHtmlShell(CUSTOM_THEME);
    expect(html).toContain('id="app"');
  });

  it('escapes HTML-significant characters in the app name and logo URL', () => {
    const xss: ThemeTokens = {
      ...CUSTOM_THEME,
      appName: 'Evil "><script>alert(1)</script>',
      logoUrl: '/logo.svg"><script>bad()</script>',
    };
    const html = renderHtmlShell(xss);
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('<script>bad()</script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&quot;');
  });
});

describe('escapeHtml', () => {
  it('escapes the five significant characters', () => {
    expect(escapeHtml(`& < > " '`)).toBe('&amp; &lt; &gt; &quot; &#39;');
  });

  it('leaves plain text unchanged', () => {
    expect(escapeHtml('TXST Speedtest Portal')).toBe('TXST Speedtest Portal');
  });
});

describe('escapeCssValue', () => {
  it('removes declaration/rule/style terminators', () => {
    expect(escapeCssValue('#fff;}<>{')).toBe('#fff');
  });

  it('leaves a valid hex color unchanged', () => {
    expect(escapeCssValue('#501214')).toBe('#501214');
  });
});
