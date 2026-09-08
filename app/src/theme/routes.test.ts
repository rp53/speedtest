import { describe, it, expect, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { themeRoutes } from './routes.js';
import { TXST_DEFAULT_THEME, type BrandingEnv } from './index.js';

/**
 * Route tests for runtime theming (Task 12.3).
 *
 * Verify GET /api/theme returns the resolved tokens as JSON and GET / returns
 * an HTML shell with the tokens injected, app name in the title, and the logo.
 * Requirements: 8.3, 8.4, 8.9.
 */

async function buildWith(env: BrandingEnv): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  await app.register(themeRoutes, { env });
  await app.ready();
  return app;
}

describe('GET /api/theme', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  it('returns the default TXST theme when no branding env is set', async () => {
    app = await buildWith({});
    const res = await app.inject({ method: 'GET', url: '/api/theme' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(TXST_DEFAULT_THEME);
  });

  it('returns resolved tokens reflecting the branding env', async () => {
    app = await buildWith({
      APP_NAME: 'Campus Net Test',
      THEME_PRIMARY: '#123456',
      THEME_ACCENT: '#abcdef',
    });
    const res = await app.inject({ method: 'GET', url: '/api/theme' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.appName).toBe('Campus Net Test');
    expect(body.colorPrimary).toBe('#123456');
    expect(body.colorAccent).toBe('#abcdef');
    // Unset roles fall back to the default theme.
    expect(body.surface950).toBe(TXST_DEFAULT_THEME.surface950);
  });

  it('falls back to the default app name when APP_NAME is too long', async () => {
    app = await buildWith({ APP_NAME: 'x'.repeat(61) });
    const res = await app.inject({ method: 'GET', url: '/api/theme' });
    expect(res.json().appName).toBe(TXST_DEFAULT_THEME.appName);
  });

  it('sends no-store so re-theming via env takes effect on reload', async () => {
    app = await buildWith({});
    const res = await app.inject({ method: 'GET', url: '/api/theme' });
    expect(res.headers['cache-control']).toBe('no-store');
  });
});

describe('GET /', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  it('returns an HTML shell with injected theme tokens and app name/logo', async () => {
    app = await buildWith({
      APP_NAME: 'Campus Net Test',
      APP_LOGO_URL: '/assets/campus-logo.svg',
      THEME_PRIMARY: '#123456',
    });
    const res = await app.inject({ method: 'GET', url: '/' });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.body).toContain('<title>Campus Net Test</title>');
    expect(res.body).toContain('src="/assets/campus-logo.svg"');
    expect(res.body).toContain('--color-primary: #123456;');
    expect(res.body).toContain('id="app"');
  });

  it('reflects a changed env on the next request without a rebuild (Req 8.9)', async () => {
    // Resolve per request from the injected env: two instances with different
    // env produce different injected tokens, standing in for an env change +
    // reload.
    const first = await buildWith({ THEME_PRIMARY: '#111111' });
    const firstRes = await first.inject({ method: 'GET', url: '/' });
    expect(firstRes.body).toContain('--color-primary: #111111;');
    await first.close();

    const second = await buildWith({ THEME_PRIMARY: '#222222' });
    const secondRes = await second.inject({ method: 'GET', url: '/' });
    expect(secondRes.body).toContain('--color-primary: #222222;');
    await second.close();
  });

  it('renders the default theme when branding env is empty', async () => {
    app = await buildWith({});
    const res = await app.inject({ method: 'GET', url: '/' });
    expect(res.body).toContain(`<title>${TXST_DEFAULT_THEME.appName}</title>`);
    expect(res.body).toContain(`--color-primary: ${TXST_DEFAULT_THEME.colorPrimary};`);
  });
});
