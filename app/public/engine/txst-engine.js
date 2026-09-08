/*
	TXST Speedtest Portal — engine orchestration wrapper
	(spec: txst-speedtest-portal, task 13.3)
	--------------------------------------------------------------------
	This is a THIN orchestration layer on top of the patched LibreSpeed
	client (`speedtest.js`) and worker (`speedtest_worker.js`) in this same
	directory. It does NOT rewrite the stock state machine or the patched
	measurement code (task 13.1). It composes the stock `Speedtest` object and
	adds the two behaviors required by Req 1.10 and Req 1.11:

	  (Req 1.10) Start-time reachability guard
	    Before the measurement engine is allowed to run, probe a lightweight
	    backend endpoint (`getIP.php`, falling back to `empty.php`) with a 10s
	    timeout. If the backend is unreachable within 10s, the test is aborted,
	    NO measurement is started, and an error state is emitted signaling
	    "test could not be started" (errorReason: 'not_started').

	  (Req 1.11) Mid-test connection-loss detection
	    While a test runs, watch the engine status stream. If the connection to
	    the backend is lost mid-test — i.e. the test cannot make progress (all
	    streams fail / no forward progress within a watchdog window) or it
	    reaches its terminal state without having produced any usable
	    measurement — the partial download/upload/latency/loss values are
	    DISCARDED and an error state is emitted signaling "did not complete"
	    (errorReason: 'did_not_complete'). NO result is submitted.

	--------------------------------------------------------------------
	Error signal shape (consumed by the UI, task 14.x)
	--------------------------------------------------------------------
	The wrapper exposes error via callbacks and via a queryable getError():

	    {
	      errorReason: 'not_started' | 'did_not_complete',
	      // 'not_started'      -> Req 1.10, show "test could not be started"
	      // 'did_not_complete' -> Req 1.11, show "did not complete"
	      message: string,        // human-readable default message
	      submitResult: false,    // ALWAYS false: the UI MUST NOT submit a result
	      phase: 'start' | 'mid-test'
	    }

	When an error fires:
	  - onerror(errorInfo) is invoked (if provided),
	  - onend(aborted=true) is invoked (stock-compatible end signal),
	  - getError() returns the errorInfo until the next start().

	The UI (14.x) MUST treat any non-null getError()/onerror as a signal to
	render the corresponding message and to NOT call POST /api/results.

	This file depends only on `speedtest.js` (which must define the global
	`Speedtest` constructor) and is plain browser JS. `node --check` passes.
*/

(function (root) {
  "use strict";

  // TXST: reachability probe budget for Start (Req 1.10). If the backend does
  // not answer a lightweight probe within this window, the test is aborted
  // before any measurement begins.
  var TXST_START_PROBE_TIMEOUT_MS = 10000;

  // TXST: mid-test watchdog. If the running test makes no forward progress for
  // this long (no change in elapsedMs advancement of measured values / status),
  // we treat the backend connection as lost (Req 1.11). This is deliberately
  // generous so a slow-but-alive link is not misclassified as a loss.
  var TXST_MIDTEST_STALL_MS = 12000;

  // TXST: how often the watchdog samples the wrapper's own status view. The
  // stock client already polls the worker every 200ms; we sample a bit slower.
  var TXST_WATCHDOG_INTERVAL_MS = 1000;

  // TXST: canonical error reasons surfaced to the UI (task 14.x).
  var TXST_ERR_NOT_STARTED = "not_started";
  var TXST_ERR_DID_NOT_COMPLETE = "did_not_complete";

  var TXST_MESSAGES = {};
  TXST_MESSAGES[TXST_ERR_NOT_STARTED] = "The test could not be started.";
  TXST_MESSAGES[TXST_ERR_DID_NOT_COMPLETE] = "The test did not complete.";

  /*
	TXST: reachability probe. Issues a single GET against `url` and resolves
	true iff a response is received within `timeoutMs`; resolves false on
	network error, HTTP-level failure, or timeout. We intentionally accept ANY
	HTTP response (even a non-2xx) as "reachable" — the goal is only to prove
	the Measurement_Backend is answering, not to validate the endpoint body.
  */
  function txstProbe(url, timeoutMs, done) {
    var settled = false;
    var finish = function (ok) {
      if (settled) return;
      settled = true;
      try {
        done(ok);
      } catch (e) {
        /* swallow: the caller's callback must not break the probe */
      }
    };
    var xhr;
    try {
      xhr = new XMLHttpRequest();
    } catch (e) {
      finish(false);
      return;
    }
    // cache-bust + cors so the probe is not served from a stale cache and works
    // cross-origin against the measurement container, mirroring the stock ping.
    var probeUrl = url + (url.indexOf("?") === -1 ? "?" : "&") + "cors=true&r=" + Math.random();
    xhr.onload = function () {
      finish(true);
    };
    xhr.onerror = function () {
      finish(false);
    };
    xhr.ontimeout = function () {
      finish(false);
    };
    try {
      xhr.open("GET", probeUrl, true);
      // XHR-level timeout is our hard 10s ceiling (Req 1.10). A defensive
      // setTimeout below covers browsers/environments where xhr.timeout is not
      // honored.
      try {
        xhr.timeout = timeoutMs;
      } catch (e) {
        /* not fatal */
      }
      xhr.send();
    } catch (e) {
      finish(false);
      return;
    }
    setTimeout(function () {
      if (!settled) {
        try {
          xhr.abort();
        } catch (e) {
          /* ignore */
        }
        finish(false);
      }
    }, timeoutMs);
  }

  /*
	TXST: derive the base measurement URL used for the reachability probe from
	the engine's selected server (multi-point) or its flat settings. Falls back
	to a relative `backend/` path when neither is available, matching the stock
	default layout.
  */
  function txstResolveProbeUrls(speedtest) {
    var base = null;
    var getIpPath = "getIP.php";
    var emptyPath = "empty.php";
    try {
      var server = speedtest && speedtest._selectedServer;
      if (server && typeof server.server === "string") {
        base = server.server;
        if (typeof server.getIpURL === "string") getIpPath = server.getIpURL;
        if (typeof server.pingURL === "string") emptyPath = server.pingURL;
      }
    } catch (e) {
      /* fall through to settings/relative */
    }
    if (base === null) {
      try {
        var s = speedtest && speedtest._settings;
        if (s && typeof s.url_getIp === "string") {
          // Flat (single-point) config: url_getIp / url_ping are already full.
          return {
            primary: s.url_getIp,
            fallback: typeof s.url_ping === "string" ? s.url_ping : s.url_getIp
          };
        }
      } catch (e) {
        /* ignore */
      }
      base = "backend/";
    }
    return {
      primary: base + getIpPath,
      fallback: base + emptyPath
    };
  }

  /*
	TxstSpeedtest — the orchestration wrapper.

	Usage (task 14.x):
	    var t = new TxstSpeedtest();
	    t.setParameter(...);            // pass-through to the stock engine
	    t.addTestPoint(...) / .setSelectedServer(...) as usual
	    t.onupdate = function (data) { ... };   // stock EXTENDED status object
	    t.onend    = function (aborted) { ... };
	    t.onerror  = function (errorInfo) { ... };  // TXST error signal
	    t.start();                      // performs the 10s reachability guard first

	`onupdate`/`onend` keep their stock meaning; `onerror` is additive.
  */
  function TxstSpeedtest(SpeedtestCtor) {
    // Allow dependency injection for tests; default to the global from
    // speedtest.js.
    var Ctor = SpeedtestCtor || root.Speedtest;
    if (typeof Ctor !== "function") {
      throw "TxstSpeedtest requires the LibreSpeed Speedtest constructor (load speedtest.js first)";
    }
    this._engine = new Ctor();
    this._error = null; // last TXST error signal, or null
    this._watchdog = null; // interval handle
    this._lastProgressT = 0; // wall-clock of last observed forward progress
    this._lastElapsedMs = -1; // last elapsedMs seen from the engine
    this._sawMeasurement = false; // did we ever observe a usable measurement?
    this._started = false; // has the underlying engine been started?
    this._ended = false; // has an end/error already been emitted?

    // public callbacks (assigned by the caller)
    this.onupdate = null;
    this.onend = null;
    this.onerror = null;
  }

  TxstSpeedtest.prototype = {
    constructor: TxstSpeedtest,

    /* ---- pass-throughs to the stock engine (unchanged semantics) ---- */
    setParameter: function (parameter, value) {
      return this._engine.setParameter(parameter, value);
    },
    addTestPoint: function (server) {
      return this._engine.addTestPoint(server);
    },
    addTestPoints: function (list) {
      return this._engine.addTestPoints(list);
    },
    loadServerList: function (url, result) {
      return this._engine.loadServerList(url, result);
    },
    selectServer: function (result) {
      return this._engine.selectServer(result);
    },
    setSelectedServer: function (server) {
      return this._engine.setSelectedServer(server);
    },
    getSelectedServer: function () {
      return this._engine.getSelectedServer();
    },
    getState: function () {
      return this._engine.getState();
    },

    /**
     * The last TXST error signal for this run, or null if none.
     * Shape: { errorReason, message, submitResult:false, phase }.
     */
    getError: function () {
      return this._error;
    },

    /**
     * Convenience for the UI (task 14.x): whether a result may be submitted.
     * Returns false whenever an error has been raised (Req 1.10, 1.11).
     */
    canSubmitResult: function () {
      return this._error === null;
    },

    /**
     * Start the test with the Req 1.10 reachability guard in front of the
     * stock engine. If the backend is unreachable within 10s, no measurement
     * is started and a 'not_started' error is emitted.
     */
    start: function () {
      var self = this;
      // reset per-run state
      this._error = null;
      this._ended = false;
      this._started = false;
      this._sawMeasurement = false;
      this._lastElapsedMs = -1;
      this._lastProgressT = 0;

      var urls = txstResolveProbeUrls(this._engine);

      // TXST (Req 1.10): probe the primary endpoint first; on failure, try the
      // fallback once. Either success within the 10s budget => proceed. The
      // total budget is bounded by TXST_START_PROBE_TIMEOUT_MS overall: we run
      // the fallback only if there is time remaining.
      var startedAt = new Date().getTime();
      txstProbe(urls.primary, TXST_START_PROBE_TIMEOUT_MS, function (ok) {
        if (ok) {
          self._beginEngine();
          return;
        }
        var elapsed = new Date().getTime() - startedAt;
        var remaining = TXST_START_PROBE_TIMEOUT_MS - elapsed;
        if (remaining <= 250 || urls.fallback === urls.primary) {
          self._raiseError(TXST_ERR_NOT_STARTED, "start");
          return;
        }
        txstProbe(urls.fallback, remaining, function (ok2) {
          if (ok2) self._beginEngine();
          else self._raiseError(TXST_ERR_NOT_STARTED, "start");
        });
      });
    },

    /**
     * Abort the underlying test (pass-through). Does not itself raise a TXST
     * error; a user-initiated abort is not a failure.
     */
    abort: function () {
      this._stopWatchdog();
      try {
        if (this._started) this._engine.abort();
      } catch (e) {
        /* aborting a not-yet-started test throws in stock code; ignore */
      }
    },

    /* ---- internal ---- */

    // TXST: wire the stock engine callbacks, start it, and arm the mid-test
    // connection-loss watchdog (Req 1.11).
    _beginEngine: function () {
      var self = this;
      this._engine.onupdate = function (data) {
        self._onEngineUpdate(data);
      };
      // The stock onend only passes `aborted`; we judge whether any usable
      // measurement occurred from the status stream (see _onEngineUpdate).
      this._engine.onend = function (aborted) {
        self._onEngineEnd(aborted);
      };
      this._started = true;
      this._lastProgressT = new Date().getTime();
      try {
        this._engine.start();
      } catch (e) {
        // Starting failed synchronously (bad state, etc.) — treat as not
        // started (Req 1.10).
        this._raiseError(TXST_ERR_NOT_STARTED, "start");
        return;
      }
      this._startWatchdog();
    },

    _onEngineUpdate: function (data) {
      if (this._ended) return;
      // Forward the stock EXTENDED status object verbatim (task 13.1).
      if (this.onupdate) {
        try {
          this.onupdate(data);
        } catch (e) {
          /* the caller's handler must not break orchestration */
        }
      }
      // Track forward progress for the watchdog (Req 1.11).
      var now = new Date().getTime();
      if (data && typeof data.elapsedMs === "number" && data.elapsedMs !== this._lastElapsedMs) {
        this._lastElapsedMs = data.elapsedMs;
      }
      if (this._hasUsableMeasurement(data)) {
        this._sawMeasurement = true;
        this._lastProgressT = now;
      }
    },

    _onEngineEnd: function (aborted) {
      if (this._ended) return;
      this._stopWatchdog();
      // A user-initiated abort is a clean end, not a failure.
      if (aborted) {
        this._emitEnd(true);
        return;
      }
      // Natural completion: if the run never produced any usable measurement,
      // the connection was effectively lost / never worked mid-test — discard
      // partials and signal "did not complete" (Req 1.11). Otherwise it is a
      // normal, submittable completion.
      if (!this._sawMeasurement) {
        this._raiseError(TXST_ERR_DID_NOT_COMPLETE, "mid-test");
        return;
      }
      this._emitEnd(false);
    },

    // TXST: a measurement is "usable" if any of the primary metrics is a
    // positive number. Stock statuses arrive as strings; coerce defensively.
    _hasUsableMeasurement: function (data) {
      if (!data) return false;
      var fields = ["dlStatus", "ulStatus", "pingStatus", "idleLatency", "loadedLatencyDl", "loadedLatencyUl"];
      for (var i = 0; i < fields.length; i++) {
        var v = Number(data[fields[i]]);
        if (isFinite(v) && v > 0) return true;
      }
      return false;
    },

    _startWatchdog: function () {
      var self = this;
      this._stopWatchdog();
      this._watchdog = setInterval(function () {
        if (self._ended) {
          self._stopWatchdog();
          return;
        }
        var now = new Date().getTime();
        // If no forward progress (no usable measurement observed) for the
        // stall window, treat the backend connection as lost (Req 1.11).
        if (now - self._lastProgressT >= TXST_MIDTEST_STALL_MS) {
          // Abort the underlying engine so its XHRs stop, then raise.
          try {
            if (self._started) self._engine.abort();
          } catch (e) {
            /* ignore */
          }
          self._raiseError(TXST_ERR_DID_NOT_COMPLETE, "mid-test");
        }
      }, TXST_WATCHDOG_INTERVAL_MS);
    },

    _stopWatchdog: function () {
      if (this._watchdog) {
        clearInterval(this._watchdog);
        this._watchdog = null;
      }
    },

    // TXST: build and emit the error signal, discard partials, and end the run.
    // NO result is submitted (submitResult is always false).
    _raiseError: function (reason, phase) {
      if (this._ended) return;
      this._ended = true;
      this._stopWatchdog();
      this._error = {
        errorReason: reason,
        message: TXST_MESSAGES[reason] || "The test failed.",
        submitResult: false, // Req 1.10 / 1.11: the UI MUST NOT submit a result
        phase: phase
      };
      if (this.onerror) {
        try {
          this.onerror(this._error);
        } catch (e) {
          /* ignore caller errors */
        }
      }
      // Stock-compatible end signal: an errored run is "aborted" from the
      // engine's perspective. The UI keys "do not submit" off getError()/onerror.
      if (this.onend) {
        try {
          this.onend(true);
        } catch (e) {
          /* ignore caller errors */
        }
      }
    },

    _emitEnd: function (aborted) {
      if (this._ended) return;
      this._ended = true;
      this._stopWatchdog();
      if (this.onend) {
        try {
          this.onend(aborted);
        } catch (e) {
          /* ignore caller errors */
        }
      }
    }
  };

  // Export for the browser and for test environments.
  //
  // The engine files are browser <script> assets (loaded by the Live_Test_View,
  // task 14.x), so the primary export is a global on `root`. The app package is
  // `"type": "module"`, which makes plain `.js` files ESM; unit tests (task 13.5)
  // therefore import this file for its side effects and read the globals below.
  // The internal helpers used by the reachability guard are attached to the
  // export object so they can be exercised in isolation without a DOM.
  root.TxstSpeedtest = TxstSpeedtest;
  root.TXST_ENGINE_ERROR_REASONS = {
    NOT_STARTED: TXST_ERR_NOT_STARTED,
    DID_NOT_COMPLETE: TXST_ERR_DID_NOT_COMPLETE
  };
  // Test-only handles (safe to expose; the guard/detection are pure of DOM).
  root.__TXST_ENGINE_INTERNALS__ = {
    _txstProbe: txstProbe,
    _txstResolveProbeUrls: txstResolveProbeUrls,
    TXST_START_PROBE_TIMEOUT_MS: TXST_START_PROBE_TIMEOUT_MS,
    TXST_MIDTEST_STALL_MS: TXST_MIDTEST_STALL_MS,
    TXST_WATCHDOG_INTERVAL_MS: TXST_WATCHDOG_INTERVAL_MS
  };
  // CommonJS fallback for consumers that load this as CJS (e.g. a `.cjs`
  // shim). Under an ESM package this branch is inert.
  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      TxstSpeedtest: TxstSpeedtest,
      TXST_ENGINE_ERROR_REASONS: root.TXST_ENGINE_ERROR_REASONS,
      _txstProbe: txstProbe,
      _txstResolveProbeUrls: txstResolveProbeUrls,
      TXST_START_PROBE_TIMEOUT_MS: TXST_START_PROBE_TIMEOUT_MS,
      TXST_MIDTEST_STALL_MS: TXST_MIDTEST_STALL_MS
    };
  }
})(typeof self !== "undefined" ? self : typeof globalThis !== "undefined" ? globalThis : this);
