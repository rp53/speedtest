/**
 * Integration test for graceful shutdown (Task 18.3, Req 7.7).
 *
 * Unlike `shutdown.test.ts`, which unit-tests {@link gracefulShutdown} against
 * fake servers/pools, this test drives the full SIGTERM path end-to-end:
 *
 *   1. Build a REAL Fastify app via {@link buildApp} and have it LISTEN on an
 *      ephemeral port (port 0) so "stop accepting new requests" is meaningful.
 *   2. Wire the production signal handlers via {@link registerShutdownSignals}
 *      with the real app, an injected fake pool whose `end()` resolves after a
 *      short delay (simulating an in-flight Results_Database op draining), and
 *      an injected `exit` spy so the test runner is never terminated.
 *   3. Emit a REAL `process.emit('SIGTERM')` and assert the sequence completes:
 *      the server is closed, the pool is ended (after its in-flight delay), and
 *      `exit(0)` is called — all within the 15s budget (Req 7.7).
 *
 * The injected `exit` never calls the real `process.exit`, and the test cleans
 * up the signal handlers and (defensively) the app in `afterEach`.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { AddressInfo } from 'node:net';
import { buildApp } from './app.js';
import {
  registerShutdownSignals,
  DEFAULT_SHUTDOWN_TIMEOUT_MS,
  type ClosablePool,
} from './shutdown.js';

const silentLogger = { info: () => {}, error: () => {} };

/**
 * A fake Results_Database pool whose `end()` resolves after `delayMs`,
 * standing in for an in-flight query that must complete/release before the
 * connection is torn down. Records whether it was called so the test can assert
 * shutdown actually waited for it.
 */
function makeDelayedPool(delayMs: number): ClosablePool & {
  ended: boolean;
  endStartedAt: number | undefined;
  endResolvedAt: number | undefined;
} {
  const pool = {
    ended: false,
    endStartedAt: undefined as number | undefined,
    endResolvedAt: undefined as number | undefined,
    end: vi.fn(async () => {
      pool.endStartedAt = Date.now();
      await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
      pool.ended = true;
      pool.endResolvedAt = Date.now();
    }),
  };
  return pool;
}

describe('graceful shutdown (integration, SIGTERM path)', () => {
  let app: FastifyInstance | undefined;
  let dispose: (() => void) | undefined;

  afterEach(async () => {
    // Remove our signal handlers so they never leak across tests.
    dispose?.();
    dispose = undefined;
    // Defensive cleanup: shutdown should already have closed the app, but if a
    // test fails before that, ensure we do not leak a listening socket. A
    // double close on an already-closed Fastify instance is a no-op.
    if (app) {
      await app.close().catch(() => {});
      app = undefined;
    }
  });

  it('on SIGTERM stops the server and ends the pool within the 15s budget, then exits 0', async () => {
    // A real, listening app on an ephemeral port so closing it genuinely stops
    // accepting new requests (Req 7.7). No DB pool is passed to buildApp so the
    // instance builds without a database; the shutdown pool is injected below.
    app = await buildApp();
    await app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = app.server.address() as AddressInfo;

    // Sanity check: the server accepts requests BEFORE shutdown.
    const before = await app.inject({ method: 'GET', url: '/healthz' });
    expect(before.statusCode).toBe(200);

    // An in-flight DB op that takes ~50ms to drain — well under the budget.
    const IN_FLIGHT_MS = 50;
    const pool = makeDelayedPool(IN_FLIGHT_MS);
    const exit = vi.fn();

    // A promise that resolves the moment the injected exit is invoked, so we
    // can await the end-to-end completion of the real handler deterministically
    // (registerShutdownSignals fires shutdown as a floating promise).
    const exited = new Promise<number>((resolve) => {
      exit.mockImplementation((code: number) => resolve(code));
    });

    const startedAt = Date.now();
    dispose = registerShutdownSignals({
      app,
      pool,
      exit,
      logger: silentLogger,
      // Explicit budget mirrors production's 15s (Req 7.7); the sequence
      // completes in ~50ms so we never actually approach it.
      timeoutMs: DEFAULT_SHUTDOWN_TIMEOUT_MS,
    });

    // Emit a REAL SIGTERM — the same event the container runtime sends.
    process.emit('SIGTERM');

    const code = await exited;
    const elapsed = Date.now() - startedAt;

    // Clean exit code after a successful drain (Req 7.7).
    expect(code).toBe(0);

    // The in-flight DB op was awaited: the pool was ended and shutdown did not
    // resolve before that op finished draining.
    expect(pool.end).toHaveBeenCalledOnce();
    expect(pool.ended).toBe(true);
    expect(pool.endResolvedAt).toBeDefined();

    // The whole sequence completed within the 15s budget, and took at least the
    // in-flight drain time (proving it waited rather than exiting early).
    expect(elapsed).toBeLessThan(DEFAULT_SHUTDOWN_TIMEOUT_MS);
    expect(elapsed).toBeGreaterThanOrEqual(IN_FLIGHT_MS);

    // The server has been closed: it no longer accepts new connections.
    await expect(
      fetch(`http://127.0.0.1:${port}/healthz`),
    ).rejects.toThrow();

    // Mark app cleaned up so afterEach's defensive close is a no-op.
    app = undefined;
  });
});
