/**
 * Graceful shutdown helper (Task 18.2, Req 7.7).
 *
 * When a Portal container receives a termination signal it must stop accepting
 * new requests and complete or safely release in-progress Results_Database
 * operations within 15 seconds before exiting (Req 7.7).
 *
 * {@link gracefulShutdown} is the testable seam that the entrypoint wires to the
 * process signal handlers. It:
 *   1. Closes the HTTP server so no new requests are accepted while in-flight
 *      requests drain (Fastify's `close()` stops the listener then waits for
 *      active requests / onClose hooks).
 *   2. Ends the database pool so pooled connections are released once in-flight
 *      queries settle (`pool.end()` waits for active clients to be returned).
 *   3. Bounds the whole sequence by `timeoutMs` (default 15_000). If the budget
 *      is exceeded, it stops waiting and force-exits with a non-zero code so a
 *      hung connection can never hold the container open past the deadline.
 *
 * The server, pool, `exit`, `now`, and `setTimer` are all injectable so the
 * behavior can be unit-tested with fakes and fake timers, and so the future
 * integration test (Task 18.3) can drive it without real signals or a real
 * `process.exit`.
 */

/** Minimal HTTP-server surface needed to stop accepting new requests. */
export interface ClosableServer {
  /** Stop accepting new requests and drain in-flight ones. */
  close(): Promise<void>;
}

/** Minimal pool surface needed to release in-flight DB operations. */
export interface ClosablePool {
  /** Wait for active clients to settle, then release all pooled connections. */
  end(): Promise<void>;
}

/** Structured logging seam; defaults to `console`. Names only, never secrets. */
export interface ShutdownLogger {
  info(msg: string): void;
  error(msg: string): void;
}

export interface GracefulShutdownOptions {
  /** The HTTP server to close first (a Fastify instance in production). */
  app: ClosableServer;
  /** The Results_Database pool to end after the server is closed. */
  pool: ClosablePool;
  /**
   * Total budget for the whole close+end sequence, in ms. On expiry the process
   * is force-exited. Defaults to 15_000 (Req 7.7).
   */
  timeoutMs?: number;
  /** The signal that triggered shutdown, for logging (e.g. 'SIGTERM'). */
  signal?: string;
  /**
   * Process-exit seam. Defaults to `process.exit`. Injectable so tests can
   * observe the exit code without terminating the test runner.
   */
  exit?: (code: number) => void;
  /** Logger seam; defaults to `console`. */
  logger?: ShutdownLogger;
  /**
   * Timer seam mirroring `setTimeout`, returning a handle passed to
   * `clearTimer`. Injectable so tests can use fake timers. Defaults to the
   * global `setTimeout`.
   */
  setTimer?: (fn: () => void, ms: number) => unknown;
  /** Clears a handle from `setTimer`. Defaults to the global `clearTimeout`. */
  clearTimer?: (handle: unknown) => void;
}

/** Exit code used when the graceful-shutdown budget is exceeded. */
export const SHUTDOWN_TIMEOUT_EXIT_CODE = 1;

/** Default graceful-shutdown budget, in milliseconds (Req 7.7). */
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 15_000;

/**
 * Gracefully shut down the app: stop accepting new requests, then release
 * in-flight Results_Database operations, bounded by `timeoutMs`.
 *
 * Resolves with `{ timedOut: false, code: 0 }` when the server closed and the
 * pool ended within the budget. If the budget is exceeded (or the close/end
 * sequence rejects), it force-exits via `exit(code)` and resolves with
 * `{ timedOut, code }`. The promise always resolves (never rejects) so callers
 * — and the integration test — can await a deterministic outcome.
 */
export async function gracefulShutdown(
  options: GracefulShutdownOptions,
): Promise<{ timedOut: boolean; code: number }> {
  const {
    app,
    pool,
    timeoutMs = DEFAULT_SHUTDOWN_TIMEOUT_MS,
    signal,
    exit = (code: number) => process.exit(code),
    logger = console,
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  } = options;

  logger.info(
    `Received ${signal ?? 'termination signal'}; starting graceful shutdown ` +
      `(budget ${timeoutMs}ms): closing server, then releasing DB pool.`,
  );

  // The ordered close sequence: stop accepting new requests, then end the pool.
  const sequence = (async () => {
    await app.close();
    await pool.end();
  })();

  // A timeout that rejects the race once the budget is exceeded. The handle is
  // cleared as soon as the sequence settles so the timer never leaks.
  let timer: unknown;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimer(() => {
      reject(new ShutdownTimeoutError(timeoutMs));
    }, timeoutMs);
  });

  try {
    await Promise.race([sequence, timeout]);
    clearTimer(timer);
    logger.info('Graceful shutdown complete; exiting.');
    exit(0);
    return { timedOut: false, code: 0 };
  } catch (err) {
    clearTimer(timer);
    const timedOut = err instanceof ShutdownTimeoutError;
    if (timedOut) {
      logger.error(
        `Graceful shutdown exceeded ${timeoutMs}ms budget; forcing exit.`,
      );
    } else {
      logger.error(
        'Graceful shutdown failed while closing server or DB pool; forcing exit. ' +
          (err instanceof Error ? err.message : String(err)),
      );
    }
    exit(SHUTDOWN_TIMEOUT_EXIT_CODE);
    return { timedOut, code: SHUTDOWN_TIMEOUT_EXIT_CODE };
  }
}

/** Error used internally to signal the shutdown budget was exceeded. */
export class ShutdownTimeoutError extends Error {
  constructor(public readonly timeoutMs: number) {
    super(`Graceful shutdown did not complete within ${timeoutMs}ms`);
    this.name = 'ShutdownTimeoutError';
  }
}

/**
 * Register SIGTERM/SIGINT handlers that invoke {@link gracefulShutdown} exactly
 * once. Returned disposer removes the handlers (useful in tests). The handlers
 * are idempotent: a second signal while a shutdown is already in flight is
 * ignored so the budget/exit logic runs only once.
 */
export function registerShutdownSignals(
  options: Omit<GracefulShutdownOptions, 'signal'>,
  signals: readonly NodeJS.Signals[] = ['SIGTERM', 'SIGINT'],
): () => void {
  let started = false;

  const makeHandler = (signal: NodeJS.Signals) => () => {
    if (started) return;
    started = true;
    void gracefulShutdown({ ...options, signal });
  };

  const handlers = signals.map((signal) => {
    const handler = makeHandler(signal);
    process.on(signal, handler);
    return [signal, handler] as const;
  });

  return () => {
    for (const [signal, handler] of handlers) {
      process.off(signal, handler);
    }
  };
}
