import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  gracefulShutdown,
  registerShutdownSignals,
  DEFAULT_SHUTDOWN_TIMEOUT_MS,
  SHUTDOWN_TIMEOUT_EXIT_CODE,
  type ClosableServer,
  type ClosablePool,
} from './shutdown.js';

/** A fake server whose `close()` resolution is controllable. */
function makeServer(): ClosableServer & { calls: number; resolve: () => void } {
  let release!: () => void;
  const pending = new Promise<void>((r) => {
    release = r;
  });
  const server = {
    calls: 0,
    resolve: release,
    close: vi.fn(async () => {
      server.calls += 1;
      await pending;
    }),
  };
  return server;
}

/** A fake pool whose `end()` resolution is controllable. */
function makePool(): ClosablePool & { calls: number; resolve: () => void } {
  let release!: () => void;
  const pending = new Promise<void>((r) => {
    release = r;
  });
  const pool = {
    calls: 0,
    resolve: release,
    end: vi.fn(async () => {
      pool.calls += 1;
      await pending;
    }),
  };
  return pool;
}

const silentLogger = { info: () => {}, error: () => {} };

describe('gracefulShutdown', () => {
  it('closes the server BEFORE ending the pool, then exits 0', async () => {
    const order: string[] = [];
    const app: ClosableServer = {
      close: vi.fn(async () => {
        order.push('close');
      }),
    };
    const pool: ClosablePool = {
      end: vi.fn(async () => {
        order.push('end');
      }),
    };
    const exit = vi.fn();

    const result = await gracefulShutdown({
      app,
      pool,
      exit,
      logger: silentLogger,
      signal: 'SIGTERM',
    });

    expect(order).toEqual(['close', 'end']);
    expect(app.close).toHaveBeenCalledOnce();
    expect(pool.end).toHaveBeenCalledOnce();
    expect(exit).toHaveBeenCalledWith(0);
    expect(result).toEqual({ timedOut: false, code: 0 });
  });

  it('does not end the pool until the server has closed', async () => {
    const server = makeServer();
    const pool = makePool();
    const exit = vi.fn();

    const done = gracefulShutdown({
      app: server,
      pool,
      exit,
      logger: silentLogger,
    });

    // Let microtasks run: close() has been called but not resolved yet.
    await Promise.resolve();
    expect(server.close).toHaveBeenCalledOnce();
    expect(pool.end).not.toHaveBeenCalled();

    // Resolve the server close; only then should the pool be ended.
    server.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(pool.end).toHaveBeenCalledOnce();

    pool.resolve();
    await done;
    expect(exit).toHaveBeenCalledWith(0);
  });

  describe('with fake timers', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('force-exits with a non-zero code when the 15s budget is exceeded', async () => {
      // Server close never resolves within the budget.
      const app: ClosableServer = {
        close: vi.fn(() => new Promise<void>(() => {})),
      };
      const pool: ClosablePool = { end: vi.fn(async () => {}) };
      const exit = vi.fn();

      const done = gracefulShutdown({
        app,
        pool,
        exit,
        logger: silentLogger,
        signal: 'SIGTERM',
      });

      // Advance to just before the default 15s budget: no exit yet.
      await vi.advanceTimersByTimeAsync(DEFAULT_SHUTDOWN_TIMEOUT_MS - 1);
      expect(exit).not.toHaveBeenCalled();

      // Cross the budget: force-exit fires with the timeout exit code.
      await vi.advanceTimersByTimeAsync(1);
      const result = await done;

      expect(exit).toHaveBeenCalledWith(SHUTDOWN_TIMEOUT_EXIT_CODE);
      expect(result).toEqual({ timedOut: true, code: SHUTDOWN_TIMEOUT_EXIT_CODE });
    });

    it('honors a custom timeoutMs bound', async () => {
      const app: ClosableServer = {
        close: vi.fn(() => new Promise<void>(() => {})),
      };
      const pool: ClosablePool = { end: vi.fn(async () => {}) };
      const exit = vi.fn();

      const done = gracefulShutdown({
        app,
        pool,
        exit,
        timeoutMs: 5_000,
        logger: silentLogger,
      });

      await vi.advanceTimersByTimeAsync(4_999);
      expect(exit).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      await done;
      expect(exit).toHaveBeenCalledWith(SHUTDOWN_TIMEOUT_EXIT_CODE);
    });

    it('completes and exits 0 when close+end finish within the budget', async () => {
      const app: ClosableServer = { close: vi.fn(async () => {}) };
      const pool: ClosablePool = { end: vi.fn(async () => {}) };
      const exit = vi.fn();

      const result = await gracefulShutdown({
        app,
        pool,
        exit,
        logger: silentLogger,
      });

      expect(result).toEqual({ timedOut: false, code: 0 });
      expect(exit).toHaveBeenCalledWith(0);
      // No timer should remain pending.
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it('force-exits non-zero if closing the server rejects', async () => {
    const app: ClosableServer = {
      close: vi.fn(async () => {
        throw new Error('close failed');
      }),
    };
    const pool: ClosablePool = { end: vi.fn(async () => {}) };
    const exit = vi.fn();

    const result = await gracefulShutdown({ app, pool, exit, logger: silentLogger });

    expect(result).toEqual({ timedOut: false, code: SHUTDOWN_TIMEOUT_EXIT_CODE });
    expect(exit).toHaveBeenCalledWith(SHUTDOWN_TIMEOUT_EXIT_CODE);
    expect(pool.end).not.toHaveBeenCalled();
  });
});

describe('registerShutdownSignals', () => {
  it('invokes shutdown once on SIGTERM and is idempotent for repeated signals', () => {
    const app: ClosableServer = { close: vi.fn(async () => {}) };
    const pool: ClosablePool = { end: vi.fn(async () => {}) };
    const exit = vi.fn();

    const dispose = registerShutdownSignals({ app, pool, exit, logger: silentLogger });

    process.emit('SIGTERM');
    process.emit('SIGTERM');
    process.emit('SIGINT');

    // close() is called once regardless of how many signals arrive.
    expect(app.close).toHaveBeenCalledOnce();

    dispose();
    // After disposal, further signals are not handled by our listener.
    process.emit('SIGTERM');
    expect(app.close).toHaveBeenCalledOnce();
  });
});
