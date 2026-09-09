/*
 * Completion / results-submission wiring (Task 14.4).
 *
 * Static asset served under public/app/ (no bundler). It re-implements the pure
 * completion logic from src/ui/completion.ts (submission-body mapping + no-grade
 * formatting) so the served page has no import/build step, and wires it to the
 * engine + DOM:
 *
 *   1. captures the pre-test Location/Ticket + optional Wi-Fi SSID from the
 *      `pretest:start` CustomEvent emitted by public/app/pre-test.js (Req 2.3,
 *      2.4);
 *   2. on a CLEAN (non-aborted, submittable) test end, builds the typed
 *      ResultsSubmissionBody from the last engine status tick + that metadata +
 *      in-browser telemetry (SSID from the pre-test form, os_info from the
 *      navigator, network_info from navigator.connection when present) and POSTs
 *      it to `POST /api/results`;
 *   3. on `201 { id }`, renders a COMPACT confirmation into the #live-completion
 *      slot ("Test complete — result saved" plus the returned result id). The
 *      full metric values are already shown live in the download/upload/ring/
 *      technical panels, so the completion view does NOT re-render them, and it
 *      shows NO letter/word grades (Req 10.8). There is no downloadable agent;
 *      telemetry is captured in-browser instead;
 *   4. if the engine reports an error / `canSubmitResult()` is false (the run
 *      could not start or did not complete, Req 1.10/1.11), submits NOTHING and
 *      instead shows the engine's error message.
 *
 * Theme: every color comes exclusively from the injected :root CSS custom
 * properties (src/theme/render.ts) via the classes in live-view.css
 * (--color-accent, --surface-panel, --text-primary, --text-secondary, ...); this
 * script sets NO colors, only structure/behavior, so a re-theme via env vars
 * applies on reload with no rebuild (Req 8.9, 10.6).
 *
 * Integration seam (mirrors public/app/live-view.js):
 *
 *   var live = window.LiveView.mount(document.getElementById('app'));
 *   var completion = window.Completion.wire(live, {
 *     metaSource: document.getElementById('app'), // emits `pretest:start`
 *     baseUrl: '',                                 // origin-relative by default
 *   });
 *   var t = new TxstSpeedtest();
 *   completion.attach(t);   // wires update/end/error, submits on clean end
 *   t.start();
 *
 * Depends only on the browser DOM + fetch + the LiveView controller. The pure
 * mapping/formatting mirrors src/ui/completion.ts (unit-tested there).
 * `node --check` passes.
 */
(function () {
  'use strict';

  var RESULTS_ENDPOINT = '/api/results';
  var ABSENT = '\u2014'; // em dash

  // --- Pure helpers (mirror src/ui/completion.ts; unit-tested on the TS side) -

  function numOrNull(v) {
    if (v === null || v === undefined || v === '') return null;
    var n = Number(v);
    return isFinite(n) ? n : null;
  }

  function numOrZero(v) {
    var n = numOrNull(v);
    return n === null ? 0 : n;
  }

  function strOrNull(v) {
    if (v === null || v === undefined) return null;
    var t = String(v).trim();
    return t === '' ? null : t;
  }

  // Loose IPv4 / IPv6 recognizers. We only need to pick the LEADING address
  // token out of the getIP.php `clientIp` string (which, with ISP info on, may
  // read like "203.0.113.5 - AS1234 Some ISP, 12.3 km"), so these favor being
  // permissive over strict validation — the server does not re-parse this.
  var IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
  // An IPv6 token has at least two colons (so we never mistake a lone token).
  var IPV6_RE = /^[0-9a-f:]+:[0-9a-f:]*$/i;

  function looksLikeIp(token) {
    if (!token) return false;
    if (IPV4_RE.test(token)) return true;
    return token.indexOf(':') !== -1 && IPV6_RE.test(token);
  }

  /**
   * Extract the LEADING IP token from the engine status `clientIp` string.
   *
   * `clientIp` is `data.processedString` from LibreSpeed getIP.php. It may be:
   *   - a bare address ("203.0.113.5" or "2001:db8::1"),
   *   - "IP - ISP..." when ISP info is enabled
   *     ("203.0.113.5 - AS1234 Some ISP, 12.3 km"),
   *   - empty / undefined.
   * We split on the ` - ` ISP separator first, then on whitespace, and return
   * the first token that looks like an IPv4 or IPv6 address. Returns null when
   * none is found. Pure; never throws.
   */
  function extractPublicIp(clientIp) {
    if (clientIp === null || clientIp === undefined) return null;
    var s = String(clientIp).trim();
    if (s === '') return null;
    // Drop the ISP suffix if present, then tokenize on any whitespace.
    var head = s.split(' - ')[0];
    var tokens = head.split(/\s+/);
    for (var i = 0; i < tokens.length; i++) {
      var token = tokens[i].trim();
      if (looksLikeIp(token)) return token;
    }
    return null;
  }

  /** Mean of the two loaded-latency phases (Req 1.8, 10.5). */
  function loadedLatencyAvg(dl, ul) {
    return (dl + ul) / 2;
  }

  /** Format a raw value to fixed decimals, or the absent placeholder (no grades). */
  function fmt(value, decimals) {
    if (value === null || value === undefined) return ABSENT;
    var n = Number(value);
    if (!isFinite(n)) return ABSENT;
    return n.toFixed(decimals);
  }

  /**
   * Capture operating-system information the browser CAN read, mapping to the
   * existing `os_info` column (Req 6.2). Combines navigator.userAgent +
   * navigator.platform, preferring the higher-fidelity navigator.userAgentData
   * (platform + brand list) when the browser exposes it. Returns null when
   * nothing usable is available. Never throws.
   */
  function captureOsInfo(nav) {
    nav = nav || (typeof navigator !== 'undefined' ? navigator : null);
    if (!nav) return null;
    try {
      var parts = [];
      var uaData = nav.userAgentData;
      if (uaData) {
        if (uaData.platform) parts.push(String(uaData.platform));
        if (Array.isArray(uaData.brands) && uaData.brands.length) {
          var brands = uaData.brands
            .filter(function (b) {
              return b && b.brand;
            })
            .map(function (b) {
              return b.version ? b.brand + ' ' + b.version : b.brand;
            });
          if (brands.length) parts.push(brands.join(', '));
        }
      }
      if (nav.platform) parts.push('platform=' + String(nav.platform));
      if (nav.userAgent) parts.push(String(nav.userAgent));
      var line = parts.join(' | ').trim();
      return line === '' ? null : line;
    } catch (e) {
      return null;
    }
  }

  /**
   * Capture network information from navigator.connection (the Network
   * Information API) when present, mapping to the existing `network_info`
   * column (Req 6.2). Reports effectiveType/downlink/rtt. Returns null when the
   * API is unavailable. Never throws.
   */
  function captureNetworkInfo(nav) {
    nav = nav || (typeof navigator !== 'undefined' ? navigator : null);
    if (!nav) return null;
    try {
      var conn = nav.connection || nav.mozConnection || nav.webkitConnection;
      if (!conn) return null;
      var parts = [];
      if (conn.effectiveType) parts.push('effectiveType=' + String(conn.effectiveType));
      if (typeof conn.downlink === 'number' && isFinite(conn.downlink)) {
        parts.push('downlink=' + conn.downlink);
      }
      if (typeof conn.rtt === 'number' && isFinite(conn.rtt)) {
        parts.push('rtt=' + conn.rtt);
      }
      var line = parts.join(' ').trim();
      return line === '' ? null : line;
    } catch (e) {
      return null;
    }
  }

  /**
   * Build the typed ResultsSubmissionBody from the last engine status tick, the
   * pre-test Location/Ticket/SSID metadata, and in-browser telemetry (Req 2.3,
   * 2.4, 3.2, 3.4, 6.2). `ip`/`ua`/User_Attributes are taken server-side and
   * intentionally omitted here.
   *
   * Location/Ticket/SSID come exclusively from `meta` (captured from the
   * pre-test flow), never from the server. `os_info`/`network_info` are read
   * from the browser navigator; each is null when unavailable.
   */
  function buildSubmissionBody(status, meta, nav) {
    status = status || {};
    meta = meta || {};
    return {
      dl_mbps: numOrZero(status.dlStatus),
      ul_mbps: numOrZero(status.ulStatus),
      ping_ms: numOrZero(status.pingStatus),
      jitter_ms: numOrZero(status.jitterStatus),
      idle_latency_ms: numOrNull(status.idleLatency),
      loaded_latency_dl_ms: numOrNull(status.loadedLatencyDl),
      loaded_latency_ul_ms: numOrNull(status.loadedLatencyUl),
      packet_loss_pct: numOrNull(status.packetLoss),
      isp: strOrNull(status.clientIsp),
      // building carries the selected building CODE (the server resolves it to
      // the building's details). floor is a number. room is optional.
      building: meta.building != null ? String(meta.building) : '',
      floor:
        meta.floor === null || meta.floor === undefined || meta.floor === ''
          ? null
          : Number(meta.floor),
      room: strOrNull(meta.room),
      ticket_number: strOrNull(meta.ticket),
      ssid: strOrNull(meta.ssid),
      os_info: captureOsInfo(nav),
      network_info: captureNetworkInfo(nav),
      // public_ip: the leading IP token surfaced by getIP.php (previously
      // discarded); private_ip: optional user-entered LAN IP from the pre-test
      // form. server_observed_ip is set server-side, never from this body.
      public_ip: extractPublicIp(status.clientIp),
      private_ip: strOrNull(meta.privateIp),
      client_log: strOrNull(status.clientLog),
    };
  }

  /**
   * Project the final engine status onto the six raw completion metrics
   * (Req 10.5) with NO grades (Req 10.8). Loaded-latency avg only when both
   * phase latencies are present.
   */
  function formatCompletionView(status) {
    status = status || {};
    var dl = numOrNull(status.loadedLatencyDl);
    var ul = numOrNull(status.loadedLatencyUl);
    var loadedAvg = dl !== null && ul !== null ? loadedLatencyAvg(dl, ul) : null;
    return {
      metrics: [
        {
          key: 'downloadMbps',
          label: 'Download',
          unit: 'Mbps',
          value: numOrNull(status.dlStatus),
          display: fmt(numOrNull(status.dlStatus), 2),
        },
        {
          key: 'uploadMbps',
          label: 'Upload',
          unit: 'Mbps',
          value: numOrNull(status.ulStatus),
          display: fmt(numOrNull(status.ulStatus), 2),
        },
        {
          key: 'idleLatencyMs',
          label: 'Idle latency',
          unit: 'ms',
          value: numOrNull(status.idleLatency),
          display: fmt(numOrNull(status.idleLatency), 2),
        },
        {
          key: 'loadedLatencyAvgMs',
          label: 'Loaded latency (avg)',
          unit: 'ms',
          value: loadedAvg,
          display: fmt(loadedAvg, 2),
        },
        {
          key: 'jitterMs',
          label: 'Jitter',
          unit: 'ms',
          value: numOrNull(status.jitterStatus),
          display: fmt(numOrNull(status.jitterStatus), 2),
        },
        {
          key: 'packetLossPct',
          label: 'Packet loss',
          unit: '%',
          value: numOrNull(status.packetLoss),
          display: fmt(numOrNull(status.packetLoss), 1),
        },
      ],
    };
  }

  function trimTrailingSlash(baseUrl) {
    return String(baseUrl).replace(/\/+$/, '');
  }

  /** Submit only on a clean, submittable end (Req 1.10, 1.11). */
  function shouldSubmit(aborted, canSubmit) {
    return !aborted && canSubmit === true;
  }

  // --- DOM helpers ------------------------------------------------------------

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

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function show(slot) {
    slot.removeAttribute('hidden');
  }

  // --- Rendering (all colors via live-view.css theme tokens) ------------------

  /**
   * Render a COMPACT completion confirmation (Req 10.5, 10.8). The measured
   * values remain visible in the live download/upload/ring/technical panels, so
   * this view does NOT re-render them — it only confirms the run completed and
   * the result was saved, embedding the returned result id. No grades, no
   * downloadable agent (telemetry is captured in-browser).
   */
  function renderCompletion(slot, resultId) {
    clear(slot);

    var children = [
      el('h2', { class: 'live-completion__title', text: 'Test complete' }),
      el('p', {
        class: 'live-completion__confirm',
        'data-testid': 'completion-confirm',
        text: 'Result saved.',
      }),
    ];
    if (resultId !== undefined && resultId !== null && resultId !== '') {
      children.push(
        el('p', { class: 'live-completion__result-id' }, [
          el('span', { class: 'live-completion__label', text: 'Result ID' }),
          el('span', {
            class: 'live-completion__value',
            'data-testid': 'completion-result-id',
            text: String(resultId),
          }),
        ]),
      );
    }

    slot.appendChild(el('div', { class: 'live-completion__view' }, children));
    show(slot);
  }

  /** Render an error message; submit nothing (Req 1.10, 1.11). */
  function renderError(slot, message) {
    clear(slot);
    slot.appendChild(
      el('div', { class: 'live-completion__error', 'data-testid': 'completion-error' }, [
        el('h2', { class: 'live-completion__title', text: 'Test not completed' }),
        el('p', {
          class: 'live-completion__error-message',
          role: 'alert',
          text: message || 'The test did not complete.',
        }),
      ]),
    );
    show(slot);
  }

  /** Render a submission failure (server did not store the result, Req 3.6). */
  function renderSubmitFailure(slot, message) {
    // The measured values remain visible in the live panels; surface a
    // not-stored notice. No result id is shown because none was persisted.
    clear(slot);
    slot.appendChild(
      el('div', { class: 'live-completion__view' }, [
        el('h2', { class: 'live-completion__title', text: 'Test complete' }),
        el('p', {
          class: 'live-completion__error-message',
          'data-testid': 'completion-submit-error',
          role: 'alert',
          text: message || 'The result could not be stored.',
        }),
      ]),
    );
    show(slot);
  }

  // --- Submission -------------------------------------------------------------

  /**
   * POST the typed body to /api/results. Resolves with the parsed id on 201,
   * rejects otherwise. Uses the injected `fetchImpl` so it is testable and so
   * the default is the browser global.
   */
  function submitResult(body, baseUrl, fetchImpl) {
    var doFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!doFetch) return Promise.reject(new Error('fetch unavailable'));
    var url = trimTrailingSlash(baseUrl || '') + RESULTS_ENDPOINT;
    return doFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'same-origin',
    }).then(function (res) {
      if (!res || res.status !== 201) {
        var err = new Error('result_not_stored');
        err.status = res ? res.status : 0;
        throw err;
      }
      return res.json().then(function (data) {
        return data && (data.id !== undefined ? data.id : data);
      });
    });
  }

  // --- Wiring -----------------------------------------------------------------

  /**
   * Wire completion handling onto a LiveView controller.
   *
   * Options:
   *   metaSource  — an EventTarget that emits `pretest:start` with
   *                 detail { building, floor, room, ticket, ssid } (default: document).
   *   baseUrl     — portal base URL for the results POST ('' = origin-relative).
   *   fetchImpl   — override fetch (testing).
   *
   * Returns a controller with:
   *   attach(engine) — wires engine.onupdate/onend/onerror; submits on clean end.
   *   end(aborted)   — call on TxstSpeedtest.onend.
   *   error(info)    — call on TxstSpeedtest.onerror.
   *   getMetadata()  — the captured pre-test metadata.
   */
  function wire(live, options) {
    options = options || {};
    var slot =
      (live && live.elements && live.elements.completionSlot) ||
      document.getElementById('live-completion');
    var baseUrl = options.baseUrl || '';
    var fetchImpl = options.fetchImpl;
    var metaSource = options.metaSource || document;

    var metadata = {
      building: null,
      floor: null,
      room: null,
      ticket: null,
      ssid: null,
      privateIp: null,
    };
    // The engine reference is set by attach() so error()/end() can consult
    // canSubmitResult() and getError() (Req 1.10/1.11).
    var engineRef = null;
    var handled = false; // guard: emit exactly one terminal view per run.

    // Capture the pre-test Location/Ticket + optional SSID (Req 2.3, 2.4, 6.2).
    if (metaSource && typeof metaSource.addEventListener === 'function') {
      metaSource.addEventListener('pretest:start', function (e) {
        var d = (e && e.detail) || {};
        metadata = {
          building: d.building != null ? d.building : null,
          floor: d.floor != null ? d.floor : null,
          room: d.room != null ? d.room : null,
          ticket: d.ticket != null ? d.ticket : null,
          ssid: d.ssid != null ? d.ssid : null,
          privateIp: d.privateIp != null ? d.privateIp : null,
        };
        // A fresh run clears any prior terminal view.
        handled = false;
        if (slot) {
          clear(slot);
          slot.setAttribute('hidden', 'hidden');
        }
      });
    }

    function lastStatus() {
      return live && typeof live.getLast === 'function' ? live.getLast() : null;
    }

    function end(aborted) {
      if (handled) return;
      var canSubmit =
        engineRef && typeof engineRef.canSubmitResult === 'function'
          ? engineRef.canSubmitResult()
          : true;

      if (!shouldSubmit(!!aborted, canSubmit)) {
        // Errored/aborted: show the engine's message, submit nothing
        // (Req 1.10, 1.11). A user abort (no error) simply shows nothing.
        var info =
          engineRef && typeof engineRef.getError === 'function'
            ? engineRef.getError()
            : null;
        if (info) {
          handled = true;
          if (slot) renderError(slot, info.message);
        }
        return;
      }

      handled = true;
      var status = lastStatus();
      // Browser-captured telemetry (os_info/network_info) + pre-test SSID are
      // included in the body; the measured metrics stay visible in the live
      // panels so the completion view only confirms + shows the result id.
      var body = buildSubmissionBody(status || {}, metadata);

      submitResult(body, baseUrl, fetchImpl)
        .then(function (id) {
          if (slot) renderCompletion(slot, id);
        })
        .catch(function () {
          // Persistence failed (Req 3.6): the measured values remain visible in
          // the live panels; surface a not-stored notice.
          if (slot) renderSubmitFailure(slot, 'The result could not be stored.');
        });
    }

    function error(info) {
      if (handled) return;
      handled = true;
      var message = (info && info.message) || 'The test did not complete.';
      if (slot) renderError(slot, message);
    }

    function attach(engine) {
      engineRef = engine;
      var priorEnd = engine.onend;
      engine.onend = function (aborted) {
        if (typeof priorEnd === 'function') priorEnd(aborted);
        end(aborted);
      };
      var priorErr = engine.onerror;
      engine.onerror = function (i) {
        if (typeof priorErr === 'function') priorErr(i);
        error(i);
      };
      return engine;
    }

    return {
      attach: attach,
      end: end,
      error: error,
      getMetadata: function () {
        return metadata;
      },
      // Expose the slot for tests / later tasks.
      slot: slot,
    };
  }

  // Expose the pure seam + wiring for e2e assertions.
  var api = {
    RESULTS_ENDPOINT: RESULTS_ENDPOINT,
    buildSubmissionBody: buildSubmissionBody,
    extractPublicIp: extractPublicIp,
    formatCompletionView: formatCompletionView,
    captureOsInfo: captureOsInfo,
    captureNetworkInfo: captureNetworkInfo,
    shouldSubmit: shouldSubmit,
    submitResult: submitResult,
    wire: wire,
  };

  if (typeof window !== 'undefined') {
    window.Completion = api;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();
