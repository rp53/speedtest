/*
 * Live_Test_View visualization components (Task 14.2).
 *
 * Static asset served under public/app/ (no bundler). It renders the live
 * visualizations that sit on top of the patched Speed_Test_Engine status
 * stream (design.md "Layout during a test"):
 *
 *   - an animated latency ring driven by requestAnimationFrame, whose sweep
 *     and value update on each engine status tick (<=1s) (Req 10.1);
 *   - symmetric download / upload panels showing live Mbps + per-phase
 *     progress, the active phase emphasized in the accent color (Req 10);
 *   - a phase stepper (idle baseline -> download -> upload -> completion) that
 *     highlights the active phase using a phaseForState mirror (Req 10.4);
 *   - a technical measurements panel surfacing idle latency, loaded-latency
 *     average, jitter, and packet loss as raw values (Req 10.3, no grades).
 *
 * How it consumes the engine (for Tasks 14.3 / 14.4 / 14.6 to build on):
 *
 *   var live = window.LiveView.mount(document.getElementById('app'));
 *   var t = new TxstSpeedtest();            // public/engine/txst-engine.js
 *   t.onupdate = function (status) { live.update(status); };
 *   t.onend    = function (aborted) { live.end(aborted); };
 *   t.onerror  = function (err) { live.error(err); };
 *   t.start();
 *
 * `update(status)` accepts the EXTENDED engine status object emitted by
 * TxstSpeedtest.onupdate:
 *   { testState, dlStatus, ulStatus, pingStatus, jitterStatus, idleLatency,
 *     loadedLatencyDl, loadedLatencyUl, packetLoss, dlProgress, ulProgress,
 *     elapsedMs, clientIp, clientIsp }
 *
 * Theme: every color is read from the injected :root CSS custom properties
 * (src/theme/render.ts) — --color-primary, --color-accent, --surface-950,
 * --surface-panel, --text-primary, --text-secondary. NO hex is hardcoded, so a
 * re-theme via env vars applies on reload with no rebuild (Req 8.9, 10.6). The
 * ring canvas resolves those variables via getComputedStyle so the drawn arc
 * matches the CSS theme.
 *
 * Slots for later tasks (kept structural so they slot in without refactor):
 *   - #live-completion holds the completion/submission view (Task 14.4).
 *   - responsive stacking / breakpoints are Task 14.6 (see live-view.css); this
 *     module is layout-agnostic and reads container widths for the ring canvas.
 *
 * Depends only on the browser DOM + the theme CSS variables. `node --check`
 * passes; the pure phaseForState/activeStep/technical logic mirrors
 * src/ui/live-view.ts (unit-tested there).
 */
(function () {
  'use strict';

  // --- Pure phase mapping mirror (mirrors src/engine/index.ts + ---------------
  // --- src/ui/live-view.ts; unit-tested on the TS side). ----------------------

  // Stepper phases in display order (Req 10.4).
  var STEPPER_PHASES = ['idle-baseline', 'download', 'upload', 'completion'];

  var STEPPER_LABELS = {
    'idle-baseline': 'Idle baseline',
    download: 'Download',
    upload: 'Upload',
    completion: 'Completion',
  };

  /**
   * Map an engine test state to exactly one stepper phase (Req 10.4).
   * Mirror of src/engine/index.ts `phaseForState`:
   *   0 not started, 1 starting, 3 ping/jitter -> idle-baseline
   *   2 download -> download; 4 upload -> upload
   *   5 finished, -1 aborted -> completion
   * Unknown states fail safe to 'idle-baseline'.
   */
  function phaseForState(state) {
    switch (state) {
      case 0:
      case 1:
      case 3:
        return 'idle-baseline';
      case 2:
        return 'download';
      case 4:
        return 'upload';
      case 5:
      case -1:
        return 'completion';
      default:
        return 'idle-baseline';
    }
  }

  /** Index of the active phase within STEPPER_PHASES (Req 10.4). */
  function activeStepFromState(state) {
    return STEPPER_PHASES.indexOf(phaseForState(state));
  }

  /** Mean of the two loaded-latency phases (Req 1.8, 10.3). */
  function loadedLatencyAvg(dl, ul) {
    return (dl + ul) / 2;
  }

  /** Project a status tick onto the four technical-panel values (Req 10.3). */
  function technicalMeasurements(status) {
    var dl = status.loadedLatencyDl;
    var ul = status.loadedLatencyUl;
    var loadedAvg =
      typeof dl === 'number' && typeof ul === 'number'
        ? loadedLatencyAvg(dl, ul)
        : null;
    return {
      idleLatencyMs: numOrNull(status.idleLatency),
      loadedLatencyAvgMs: loadedAvg,
      jitterMs: numOrNull(status.jitterStatus),
      packetLossPct: numOrNull(status.packetLoss),
    };
  }

  // --- small helpers ----------------------------------------------------------

  function numOrNull(v) {
    if (v === null || v === undefined || v === '') return null;
    var n = Number(v);
    return isFinite(n) ? n : null;
  }

  /** Format a metric as a fixed-decimal string, or an em-dash when absent. */
  function fmt(v, decimals) {
    if (v === null || v === undefined) return '\u2014';
    var n = Number(v);
    if (!isFinite(n)) return '\u2014';
    return n.toFixed(decimals);
  }

  /** Clamp a progress-like value into [0, 1]. */
  function clamp01(v) {
    var n = Number(v);
    if (!isFinite(n)) return 0;
    if (n < 0) return 0;
    if (n > 1) return 1;
    return n;
  }

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'text') node.textContent = attrs[k];
        else node.setAttribute(k, attrs[k]);
      });
    }
    (children || []).forEach(function (c) {
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return node;
  }

  /**
   * Read a theme CSS custom property off :root (Req 10.6). Falls back to
   * `currentColor` if the variable is unset so nothing renders invisibly; we
   * NEVER hardcode a hex value here.
   */
  function themeVar(name) {
    try {
      var v = getComputedStyle(document.documentElement)
        .getPropertyValue(name)
        .trim();
      return v || 'currentColor';
    } catch (e) {
      return 'currentColor';
    }
  }

  // --- Latency ring (Req 10.1) ------------------------------------------------

  // Latency (ms) mapped onto the ring sweep fraction. A soft ceiling keeps the
  // ring readable; higher latencies simply saturate the sweep.
  var RING_MAX_MS = 300;

  function LatencyRing() {
    this.canvas = el('canvas', {
      class: 'live-ring__canvas',
      'data-testid': 'latency-ring-canvas',
    });
    this.valueEl = el('div', {
      class: 'live-ring__value',
      'data-testid': 'latency-ring-value',
      text: '\u2014',
    });
    this.unitEl = el('div', { class: 'live-ring__unit', text: 'ms' });
    this.root = el('div', { class: 'live-ring', 'data-testid': 'latency-ring' }, [
      el('div', { class: 'live-ring__label', text: 'Latency' }),
      this.canvas,
      el('div', { class: 'live-ring__readout' }, [this.valueEl, this.unitEl]),
    ]);
    // Target sweep fraction [0,1] we animate toward; the current fraction eases
    // toward it each rAF frame so the ring animates smoothly (Req 10.1).
    this._target = 0;
    this._current = 0;
    this._latencyMs = null;
    this._raf = null;
  }
  LatencyRing.prototype.setLatency = function (ms) {
    this._latencyMs = numOrNull(ms);
    var frac = this._latencyMs === null ? 0 : this._latencyMs / RING_MAX_MS;
    this._target = clamp01(frac);
    this.valueEl.textContent = this._latencyMs === null ? '\u2014' : fmt(this._latencyMs, 0);
  };
  LatencyRing.prototype.start = function () {
    var self = this;
    if (self._raf !== null) return;
    var step = function () {
      // Ease the current sweep toward the target for a smooth animation.
      self._current += (self._target - self._current) * 0.15;
      if (Math.abs(self._target - self._current) < 0.001) {
        self._current = self._target;
      }
      self._draw();
      self._raf = requestAnimationFrame(step);
    };
    self._raf = requestAnimationFrame(step);
  };
  LatencyRing.prototype.stop = function () {
    if (this._raf !== null) {
      cancelAnimationFrame(this._raf);
      this._raf = null;
    }
    // One final synchronous draw so the terminal value is shown even if the
    // rAF loop is stopped (e.g. on completion or in headless environments).
    this._current = this._target;
    this._draw();
  };
  LatencyRing.prototype._draw = function () {
    var canvas = this.canvas;
    var ctx;
    try {
      ctx = canvas.getContext('2d');
    } catch (e) {
      return;
    }
    if (!ctx) return;
    // Size the drawing buffer to the container width and devicePixelRatio so
    // the ring is crisp and never overflows (full responsive sizing is Task
    // 14.6; this base sizing keeps it correct meanwhile).
    var dpr = window.devicePixelRatio || 1;
    var cssSize = Math.max(1, Math.round(canvas.clientWidth || 180));
    var px = Math.round(cssSize * dpr);
    if (canvas.width !== px || canvas.height !== px) {
      canvas.width = px;
      canvas.height = px;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssSize, cssSize);

    var cx = cssSize / 2;
    var cy = cssSize / 2;
    var radius = cssSize / 2 - Math.max(6, cssSize * 0.06);
    var lineWidth = Math.max(4, cssSize * 0.07);
    var startAngle = -Math.PI / 2;
    var endAngle = startAngle + this._current * Math.PI * 2;

    // Track (unfilled) arc — themed surface-panel tint.
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.lineWidth = lineWidth;
    ctx.strokeStyle = themeVar('--surface-panel');
    ctx.stroke();

    // Sweep arc — themed accent (Req 10.6).
    if (this._current > 0) {
      ctx.beginPath();
      ctx.arc(cx, cy, radius, startAngle, endAngle);
      ctx.lineWidth = lineWidth;
      ctx.lineCap = 'round';
      ctx.strokeStyle = themeVar('--color-accent');
      ctx.stroke();
    }
  };

  // --- Bandwidth panel (download / upload) (Req 10) ---------------------------

  function BandwidthPanel(kind, label) {
    this.kind = kind; // 'download' | 'upload'
    this.valueEl = el('span', {
      class: 'live-bw__value',
      'data-testid': kind + '-mbps',
      text: '\u2014',
    });
    this.bar = el('div', {
      class: 'live-bw__bar-fill',
      'data-testid': kind + '-progress',
    });
    this.root = el(
      'div',
      { class: 'live-bw live-bw--' + kind, 'data-testid': kind + '-panel' },
      [
        el('div', { class: 'live-bw__label', text: label }),
        el('div', { class: 'live-bw__readout' }, [
          this.valueEl,
          el('span', { class: 'live-bw__unit', text: 'Mbps' }),
        ]),
        el('div', { class: 'live-bw__bar' }, [this.bar]),
      ],
    );
  }
  BandwidthPanel.prototype.update = function (mbps, progress, active) {
    this.valueEl.textContent = fmt(numOrNull(mbps), 2);
    this.bar.style.width = (clamp01(progress) * 100).toFixed(1) + '%';
    if (active) this.root.setAttribute('data-active', 'true');
    else this.root.removeAttribute('data-active');
  };

  // --- Phase stepper (Req 10.4) -----------------------------------------------

  function PhaseStepper() {
    this.steps = {};
    var items = STEPPER_PHASES.map(
      function (phase, i) {
        var item = el(
          'li',
          {
            class: 'live-step',
            'data-phase': phase,
            'data-testid': 'step-' + phase,
          },
          [
            el('span', { class: 'live-step__index', text: String(i + 1) }),
            el('span', { class: 'live-step__label', text: STEPPER_LABELS[phase] }),
          ],
        );
        this.steps[phase] = item;
        return item;
      }.bind(this),
    );
    this.root = el(
      'ol',
      { class: 'live-stepper', 'data-testid': 'phase-stepper' },
      items,
    );
  }
  PhaseStepper.prototype.setState = function (state) {
    var activeIdx = activeStepFromState(state);
    STEPPER_PHASES.forEach(
      function (phase, i) {
        var item = this.steps[phase];
        item.removeAttribute('data-active');
        item.removeAttribute('data-complete');
        if (i < activeIdx) item.setAttribute('data-complete', 'true');
        else if (i === activeIdx) item.setAttribute('data-active', 'true');
      }.bind(this),
    );
  };

  // --- Technical measurements panel (Req 10.3) --------------------------------

  function TechnicalPanel() {
    this.cells = {};
    var defs = [
      { key: 'idleLatencyMs', label: 'Idle latency', unit: 'ms', decimals: 2 },
      { key: 'loadedLatencyAvgMs', label: 'Loaded latency (avg)', unit: 'ms', decimals: 2 },
      { key: 'jitterMs', label: 'Jitter', unit: 'ms', decimals: 2 },
      { key: 'packetLossPct', label: 'Packet loss', unit: '%', decimals: 1 },
    ];
    var items = defs.map(
      function (d) {
        var value = el('span', {
          class: 'live-tech__value',
          'data-testid': 'tech-' + d.key,
          text: '\u2014',
        });
        this.cells[d.key] = { value: value, decimals: d.decimals };
        return el('div', { class: 'live-tech__item' }, [
          el('span', { class: 'live-tech__label', text: d.label }),
          el('span', { class: 'live-tech__measure' }, [
            value,
            el('span', { class: 'live-tech__unit', text: d.unit }),
          ]),
        ]);
      }.bind(this),
    );
    this.root = el(
      'div',
      { class: 'live-tech', 'data-testid': 'technical-panel' },
      items,
    );
  }
  TechnicalPanel.prototype.update = function (tech) {
    var self = this;
    Object.keys(this.cells).forEach(function (key) {
      var cell = self.cells[key];
      cell.value.textContent = fmt(tech[key], cell.decimals);
    });
  };

  // --- Compose the Live_Test_View --------------------------------------------

  /**
   * Mount the live visualization components into `mount` and return a
   * controller wired to consume the engine status stream.
   *
   * Returned controller:
   *   update(status)  — call on each TxstSpeedtest.onupdate tick (Req 10.1-10.4)
   *   end(aborted)    — call on TxstSpeedtest.onend
   *   error(errInfo)  — call on TxstSpeedtest.onerror
   *   attach(engine)  — convenience: wires update/end/error onto a TxstSpeedtest
   *   getLast()       — last status seen (for the 14.4 completion view)
   *   elements        — { view, completionSlot } for the completion view to fill
   */
  function mount(mountEl) {
    var stepper = new PhaseStepper();
    var ring = new LatencyRing();
    var dlPanel = new BandwidthPanel('download', 'Download');
    var ulPanel = new BandwidthPanel('upload', 'Upload');
    var tech = new TechnicalPanel();

    // Structural slot for the completion / submission view (Task 14.4).
    var completionSlot = el('div', {
      class: 'live-completion',
      id: 'live-completion',
      'data-testid': 'live-completion-slot',
      hidden: 'hidden',
    });

    // Primary row: latency ring + symmetric download/upload panels sit in a
    // single horizontal row so the whole view fits on one screen. The DOM
    // order (ring -> download -> upload) is preserved so the responsive
    // single-column layout can collapse this row into a stack on mobile.
    var primary = el('div', { class: 'live-primary' }, [
      ring.root,
      dlPanel.root,
      ulPanel.root,
    ]);

    var view = el(
      'div',
      { class: 'live-view', 'data-testid': 'live-view' },
      [stepper.root, primary, tech.root, completionSlot],
    );

    mountEl.appendChild(view);
    ring.start();

    var last = null;

    function update(status) {
      if (!status) return;
      last = status;
      // Phase stepper highlight (Req 10.4).
      if (typeof status.testState !== 'undefined') {
        stepper.setState(status.testState);
      }
      // Latency ring: prefer the live ping/loaded latency, fall back to idle
      // baseline before load (Req 10.1).
      var ringMs =
        numOrNull(status.pingStatus) !== null
          ? numOrNull(status.pingStatus)
          : numOrNull(status.idleLatency);
      ring.setLatency(ringMs);
      // Bandwidth panels + active-phase emphasis (Req 10).
      var phase =
        typeof status.testState !== 'undefined'
          ? phaseForState(status.testState)
          : null;
      dlPanel.update(status.dlStatus, status.dlProgress, phase === 'download');
      ulPanel.update(status.ulStatus, status.ulProgress, phase === 'upload');
      // Technical panel (Req 10.3).
      tech.update(technicalMeasurements(status));
    }

    function end(aborted) {
      // Freeze the ring animation on its terminal value; completion view is
      // Task 14.4. Mark the stepper complete on a clean (non-aborted) end.
      ring.stop();
      if (!aborted) stepper.setState(5);
    }

    function error() {
      // On a test error (Req 1.10/1.11) stop the animation; the pre-test/
      // completion layers surface the message and suppress submission.
      ring.stop();
    }

    function attach(engine) {
      engine.onupdate = update;
      var priorEnd = engine.onend;
      engine.onend = function (aborted) {
        end(aborted);
        if (typeof priorEnd === 'function') priorEnd(aborted);
      };
      var priorErr = engine.onerror;
      engine.onerror = function (info) {
        error(info);
        if (typeof priorErr === 'function') priorErr(info);
      };
      return engine;
    }

    return {
      update: update,
      end: end,
      error: error,
      attach: attach,
      getLast: function () {
        return last;
      },
      elements: {
        view: view,
        completionSlot: completionSlot,
      },
      // Sub-controllers exposed for testing / later tasks.
      components: {
        stepper: stepper,
        ring: ring,
        download: dlPanel,
        upload: ulPanel,
        technical: tech,
      },
    };
  }

  // Expose the pure seam + mount for Tasks 14.3/14.4/14.6 and e2e assertions.
  var api = {
    STEPPER_PHASES: STEPPER_PHASES,
    STEPPER_LABELS: STEPPER_LABELS,
    phaseForState: phaseForState,
    activeStepFromState: activeStepFromState,
    loadedLatencyAvg: loadedLatencyAvg,
    technicalMeasurements: technicalMeasurements,
    mount: mount,
  };

  if (typeof window !== 'undefined') {
    window.LiveView = api;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();
