import { describe, it, expect, afterEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';

describe('application bootstrap', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  it('builds a Fastify instance and responds on the liveness probe', async () => {
    app = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('serves the branding logo at /assets/itac-logo.png with 200 and an image content-type', async () => {
    // The default theme references /assets/itac-logo.png; the second
    // @fastify/static root (prefix /assets/, decorateReply:false) must serve it.
    app = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/assets/itac-logo.png' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('image/png');
  });
});
