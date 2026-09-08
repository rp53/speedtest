/**
 * Integration tests for the TXST Speedtest engine orchestration wrapper
 * (spec: txst-speedtest-portal, task 13.5).
 *
 * These are BEHAVIORAL integration tests (not property tests) for the
 * `TxstSpeedtest` wrapper in `public/engine/txst-engine.js`. They exercise:
 *
 *   - Req 1.10  Backend unreachable within 10s at Start -> abort, error signal
 *               errorReason:'not_started', submitResult:false, NO result
 *               submitted, and the underlying measurement engine never started.
 *   - Req 1.11  Mid-test connection loss -> discard partials, error signal
 *               errorReason:'did_not_complete', submitResult:false, NO result
 *               submitted (covers both the natural-completion-with-no-usable-
 *               measurement path and the watchdog stall path).
 *   - Req 1.9   getIP with ISP present -> clientIsp captured; without ISP ->
 *               clientIsp null. The worker's `txstIspString` rule is a Web
 *               Worker global (not importable), so the rule is exercised at the
 *               level the wrapper exposes it: `clientIsp` on the forwarded
 *               status object, driven by a fake engine emitting `rawIspInfo`
 *               variants through the documented derivation rule.
 *
 * ---------------------------------------------------------------------------
 * Loading the browser-script wrapper under vitest (ESM, node env)
 * ---------------------------------------------------------------------------
 * The app package is ESM ("type":"module"), so `txst-engine.js` is treated as
 * an ES module by the loader. The file is an IIFE that attaches its exports as
 * GLOBALS on `root` (`self`/`globalThis`) — `TxstSpeedtest`,
 * `TXST_ENGINE_ERROR_REASONS`, and `__TXST_ENGINE_INTERNALS__`. It also depends
 * on the browser global `XMLHttpRequest` (used by the 10s reachability probe).
 *
 * Under the node vitest environment there is no `XMLHttpRequest`, so we install
 * a stub on `globalThis` BEFORE importing the wrapper, then dynamically
 * `import()` the `.js` purely for its side-effect globals and read them back
 * off `globalThis`. Fake timers drive the 10s probe timeout and the mid-test
 * watchdog without any real network or wall-clock waiting.
 */
import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  vi,
  beforeAll,
} from 'vitest';

// ---------------------------------------------------------------------------
// Stubbed XMLHttpRequest
// ---------------------------------------------------------------------------
// The wrapper's reachability probe (Req 1.10) constructs `new XMLHttpRequest()`,
// assigns onload/onerror/ontimeout, then calls open()/send(). This controllable
// stub lets a test decide, per instance, whether the probe "reaches" the
// backend, errors, or simply hangs (so the 10s timeout can fire under fake
// timers). Every constructed instance is recorded for assertions.

type ProbeMode = 'hang' | 'load' | 'error';

class StubXHR {
  static instances: StubXHR[] = [];
  // Default behavior applied to newly-constructed instances.
  static mode: ProbeMode = 'hang';

  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  timeout = 0;
  method = '';
  url = '';
  sent = false;
  aborted = false;

  constructor() {
    StubXHR.instances.push(this);
  }

  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }

  send(): void {
    this.sent = true;
    // Fire synchronously-but-deferred so the wrapper has finished wiring
    // callbacks. 'hang' fires nothing (the 10s ceiling handles it).
    if (StubXHR.mode === 'load') {
      queueMicrotask(() => this.onload && this.onload());
    } else if (StubXHR.mode === 'error') {
      queueMicrotask(() => this.onerror && this.onerror());
    }
  }

  abort(): void {
    this.aborted = true;
  }

  static reset(): void {
    StubXHR.instances = [];
    StubXHR.mode = 'hang';
  }
}

// ---------------------------------------------------------------------------
// Fake Speedtest engine (injected via `new TxstSpeedtest(FakeSpeedtestCtor)`)
// ---------------------------------------------------------------------------
// Mirrors the small slice of the stock `Speedtest` surface the wrapper touches:
//  - `_selectedServer` / `_settings` (read by txstResolveProbeUrls),
//  - `onupdate` / `onend` (assigned by the wrapper in _beginEngine),
//  - `start()` / `abort()`.
// It records whether it was started and lets a test drive the status stream
// and the terminal end signal to simulate mid-test behavior.

interface FakeStatus {
  [key: string]: unknown;
}

class FakeSpeedtest {
  // Flat settings so txstResolveProbeUrls yields deterministic probe URLs.
  _settings: Record<string, string> = {
    url_getIp: 'backend/getIP.php',
    url_ping: 'backend/empty.php',
  };
  _selectedServer: unknown = null;

  onupdate: ((data: FakeStatus) => void) | null = null;
  onend: ((aborted: boolean) => void) | null = null;

  startCalls = 0;
  abortCalls = 0;
  started = false;

  start(): void {
    this.startCalls += 1;
    this.started = true;
  }

  abort(): void {
    this.abortCalls += 1;
  }

  // Test helpers to drive the engine's callbacks (as the real worker would).
  emit(status: FakeStatus): void {
    if (this.onupdate) this.onupdate(status);
  }

  finish(aborted: boolean): void {
    if (this.onend) this.onend(aborted);
  }
}

/**
 * The wrapper instantiates its injected engine with `new Ctor()`, so tests must
 * inject a constructor (not a factory). This helper returns a constructable
 * function that always yields the provided `fake` instance, letting a test keep
 * a handle to drive the engine's callbacks after construction.
 */
function ctorReturning(fake: FakeSpeedtest): unknown {
  return function (this: unknown) {
    return fake;
  } as unknown;
}

// ---------------------------------------------------------------------------
// ISP derivation rule (Req 1.9), replicated from the worker's `txstIspString`.
// ---------------------------------------------------------------------------
// The worker is a Web Worker global script and is not importable here; the
// documented rule (public/engine/speedtest_worker.js, `txstIspString`) is
// replicated so we can drive the fake engine's forwarded `clientIsp` exactly
// as the patched worker would populate it from getIP.php's `rawIspInfo`.
function deriveClientIsp(rawIspInfo: unknown): string | null {
  const info = rawIspInfo as
    | { org?: unknown; asn?: { name?: unknown }; as_name?: unknown }
    | string
    | null
    | undefined;
  if (!info || typeof info !== 'object') return null;
  if (typeof info.org === 'string' && info.org) return info.org;
  if (
    info.asn &&
    typeof info.asn === 'object' &&
    typeof info.asn.name === 'string' &&
    info.asn.name
  ) {
    return info.asn.name;
  }
  if (typeof info.as_name === 'string' && info.as_name) return info.as_name;
  return null;
}

// ---------------------------------------------------------------------------
// Wrapper handles, populated once by loading the browser script for its
// side-effect globals.
// ---------------------------------------------------------------------------
type TxstErrorInfo = {
  errorReason: string;
  message: string;
  submitResult: boolean;
  phase: string;
};

interface TxstSpeedtestInstance {
  onupdate: ((data: FakeStatus) => void) | null;
  onend: ((aborted: boolean) => void) | null;
  onerror: ((info: TxstErrorInfo) => void) | null;
  start(): void;
  abort(): void;
  getError(): TxstErrorInfo | null;
  canSubmitResult(): boolean;
}

type TxstSpeedtestCtor = new (ctor: unknown) => TxstSpeedtestInstance;

let TxstSpeedtest: TxstSpeedtestCtor;
let ERROR_REASONS: { NOT_STARTED: string; DID_NOT_COMPLETE: string };
let INTERNALS: {
  TXST_START_PROBE_TIMEOUT_MS: number;
  TXST_MIDTEST_STALL_MS: number;
  TXST_WATCHDOG_INTERVAL_MS: number;
};

beforeAll(async () => {
  // Install the XHR stub BEFORE importing the wrapper (the module reads the
  // global lazily inside the probe, but installing early keeps intent clear).
  (globalThis as unknown as { XMLHttpRequest: unknown }).XMLHttpRequest =
    StubXHR as unknown;

  // Dynamic import of the browser <script> purely for its side-effect globals.
  // (createRequire is the CJS alternative; dynamic import is the idiomatic ESM
  // path and works because the IIFE assigns onto globalThis regardless.)
  await import('../public/engine/txst-engine.js');

  const g = globalThis as unknown as {
    TxstSpeedtest: TxstSpeedtestCtor;
    TXST_ENGINE_ERROR_REASONS: typeof ERROR_REASONS;
    __TXST_ENGINE_INTERNALS__: typeof INTERNALS;
  };
  TxstSpeedtest = g.TxstSpeedtest;
  ERROR_REASONS = g.TXST_ENGINE_ERROR_REASONS;
  INTERNALS = g.__TXST_ENGINE_INTERNALS__;
});

describe('TxstSpeedtest engine orchestration wrapper (integration)', () => {
  beforeEach(() => {
    StubXHR.reset();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  // -------------------------------------------------------------------------
  // Req 1.10 — backend unreachable within 10s at Start
  // -------------------------------------------------------------------------
  it('aborts with errorReason "not_started" when the backend is unreachable within 10s (Req 1.10)', async () => {
    StubXHR.mode = 'hang'; // probe never answers -> the 10s ceiling must fire

    const fake = new FakeSpeedtest();
    const wrapper = new TxstSpeedtest(ctorReturning(fake));

    let submittedResult = false; // proxy for "the UI submitted a result"
    let errorInfo: TxstErrorInfo | null = null;
    let endAborted: boolean | null = null;

    wrapper.onerror = (info) => {
      errorInfo = info;
    };
    wrapper.onend = (aborted) => {
      endAborted = aborted;
      // A well-behaved UI only submits on a clean, non-aborted end AND when
      // submission is allowed. Model that here to prove no result is submitted.
      if (!aborted && wrapper.canSubmitResult()) submittedResult = true;
    };

    wrapper.start();

    // A probe XHR was constructed and sent, but the engine has NOT started yet.
    expect(StubXHR.instances.length).toBeGreaterThanOrEqual(1);
    expect(fake.startCalls).toBe(0);

    // Advance to (and just past) the 10s reachability ceiling. Flush the
    // primary probe timeout, then the single fallback probe's timeout.
    await vi.advanceTimersByTimeAsync(INTERNALS.TXST_START_PROBE_TIMEOUT_MS);
    await vi.advanceTimersByTimeAsync(INTERNALS.TXST_START_PROBE_TIMEOUT_MS);

    // Error signal per Req 1.10.
    expect(errorInfo).not.toBeNull();
    expect(errorInfo!.errorReason).toBe(ERROR_REASONS.NOT_STARTED);
    expect(errorInfo!.errorReason).toBe('not_started');
    expect(errorInfo!.submitResult).toBe(false);
    expect(errorInfo!.phase).toBe('start');

    // The stock-compatible end signal fires as "aborted", and NO result is
    // submitted; the underlying measurement engine was never started.
    expect(endAborted).toBe(true);
    expect(submittedResult).toBe(false);
    expect(wrapper.canSubmitResult()).toBe(false);
    expect(fake.startCalls).toBe(0);
    expect(fake.started).toBe(false);
  });

  // -------------------------------------------------------------------------
  // Req 1.11 — mid-test connection loss (natural end, no usable measurement)
  // -------------------------------------------------------------------------
  it('discards partials with errorReason "did_not_complete" when the test ends without a usable measurement (Req 1.11)', async () => {
    StubXHR.mode = 'load'; // backend reachable -> the engine is allowed to start

    const fake = new FakeSpeedtest();
    const wrapper = new TxstSpeedtest(ctorReturning(fake));

    let submittedResult = false;
    let errorInfo: TxstErrorInfo | null = null;

    wrapper.onerror = (info) => {
      errorInfo = info;
    };
    wrapper.onend = (aborted) => {
      if (!aborted && wrapper.canSubmitResult()) submittedResult = true;
    };

    wrapper.start();

    // Let the reachability probe resolve (queueMicrotask) so the engine starts.
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.startCalls).toBe(1);

    // Simulate partial-but-unusable progress: elapsed time advances but no
    // metric ever becomes a positive number (connection lost before any real
    // measurement). These partials must be discarded, not submitted.
    fake.emit({
      testState: 1,
      elapsedMs: 200,
      dlStatus: 0,
      ulStatus: 0,
      pingStatus: 0,
      idleLatency: null,
      loadedLatencyDl: null,
      loadedLatencyUl: null,
    });
    fake.emit({ testState: 2, elapsedMs: 400, dlStatus: 0 });

    // The engine reaches a NATURAL (non-aborted) terminal state without having
    // produced any usable measurement -> Req 1.11.
    fake.finish(false);

    expect(errorInfo).not.toBeNull();
    expect(errorInfo!.errorReason).toBe(ERROR_REASONS.DID_NOT_COMPLETE);
    expect(errorInfo!.errorReason).toBe('did_not_complete');
    expect(errorInfo!.submitResult).toBe(false);
    expect(errorInfo!.phase).toBe('mid-test');

    // Partials discarded, no result submitted.
    expect(submittedResult).toBe(false);
    expect(wrapper.canSubmitResult()).toBe(false);
  });

  // -------------------------------------------------------------------------
  // Req 1.11 — mid-test connection loss detected by the stall watchdog
  // -------------------------------------------------------------------------
  it('detects a stalled mid-test connection via the watchdog and signals "did_not_complete" (Req 1.11)', async () => {
    StubXHR.mode = 'load';

    const fake = new FakeSpeedtest();
    const wrapper = new TxstSpeedtest(ctorReturning(fake));

    let errorInfo: TxstErrorInfo | null = null;
    wrapper.onerror = (info) => {
      errorInfo = info;
    };

    wrapper.start();
    await vi.advanceTimersByTimeAsync(0); // probe resolves, engine starts
    expect(fake.startCalls).toBe(1);

    // No further status ever arrives (connection silently lost). Advance past
    // the watchdog stall window; the watchdog must abort the engine and raise.
    await vi.advanceTimersByTimeAsync(
      INTERNALS.TXST_MIDTEST_STALL_MS + INTERNALS.TXST_WATCHDOG_INTERVAL_MS,
    );

    expect(errorInfo).not.toBeNull();
    expect(errorInfo!.errorReason).toBe(ERROR_REASONS.DID_NOT_COMPLETE);
    expect(errorInfo!.submitResult).toBe(false);
    expect(errorInfo!.phase).toBe('mid-test');

    // The wrapper aborts the underlying engine so its XHRs stop.
    expect(fake.abortCalls).toBeGreaterThanOrEqual(1);
    expect(wrapper.canSubmitResult()).toBe(false);
  });

  // A control case: a run that DOES produce a usable measurement and ends
  // naturally is submittable (no error). This anchors the two negative cases
  // above by showing the wrapper does not spuriously flag healthy runs.
  it('allows submission when a usable measurement is produced and the test ends cleanly', async () => {
    StubXHR.mode = 'load';

    const fake = new FakeSpeedtest();
    const wrapper = new TxstSpeedtest(ctorReturning(fake));

    let submittedResult = false;
    wrapper.onend = (aborted) => {
      if (!aborted && wrapper.canSubmitResult()) submittedResult = true;
    };

    wrapper.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.startCalls).toBe(1);

    // A real, usable measurement: a positive download throughput.
    fake.emit({ testState: 2, elapsedMs: 1000, dlStatus: 95.4 });
    fake.finish(false);

    expect(wrapper.getError()).toBeNull();
    expect(wrapper.canSubmitResult()).toBe(true);
    expect(submittedResult).toBe(true);
  });

  // -------------------------------------------------------------------------
  // Req 1.9 — getIP ISP capture (clientIsp present vs null)
  // -------------------------------------------------------------------------
  describe('getIP ISP capture (Req 1.9)', () => {
    /**
     * Drive a fake engine through a clean run, forwarding a status object whose
     * `clientIsp` is derived from a `rawIspInfo` payload exactly as the patched
     * worker's `txstIspString` rule dictates. Returns the `clientIsp` value the
     * wrapper forwarded to `onupdate`.
     */
    async function runAndCaptureClientIsp(
      rawIspInfo: unknown,
    ): Promise<string | null> {
      StubXHR.mode = 'load';
      const fake = new FakeSpeedtest();
      const wrapper = new TxstSpeedtest(ctorReturning(fake));

      let forwarded: FakeStatus | null = null;
      wrapper.onupdate = (data) => {
        forwarded = data;
      };

      wrapper.start();
      // Resolve the probe (queueMicrotask) under fake timers so the engine
      // starts before we drive the status stream.
      await vi.advanceTimersByTimeAsync(0);

      const clientIsp = deriveClientIsp(rawIspInfo);
      fake.emit({
        testState: 4,
        elapsedMs: 3000,
        dlStatus: 95.4,
        ulStatus: 42.1,
        clientIp: '203.0.113.7',
        clientIsp,
      });
      fake.finish(false);

      expect(forwarded).not.toBeNull();
      return (forwarded as unknown as { clientIsp: string | null }).clientIsp;
    }

    it('captures clientIsp when ISP info is present (rawIspInfo.org)', async () => {
      const isp = await runAndCaptureClientIsp({
        org: 'Texas State University',
      });
      expect(isp).toBe('Texas State University');
    });

    it('captures clientIsp from rawIspInfo.asn.name when org is absent', async () => {
      const isp = await runAndCaptureClientIsp({ asn: { name: 'AS-TXST-NET' } });
      expect(isp).toBe('AS-TXST-NET');
    });

    it('captures clientIsp from rawIspInfo.as_name (offline DB) when org/asn are absent', async () => {
      const isp = await runAndCaptureClientIsp({ as_name: 'TXST Offline ASN' });
      expect(isp).toBe('TXST Offline ASN');
    });

    it('sets clientIsp to null when no ISP info is available (rawIspInfo is empty string)', async () => {
      const isp = await runAndCaptureClientIsp('');
      expect(isp).toBeNull();
    });

    it('sets clientIsp to null when rawIspInfo has no usable ISP fields', async () => {
      const isp = await runAndCaptureClientIsp({ ip: '203.0.113.7' });
      expect(isp).toBeNull();
    });
  });
});
