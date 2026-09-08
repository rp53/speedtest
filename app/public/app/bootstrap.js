/*
 * Live_Test_View production bootstrap.
 *
 * The pre-test flow (pre-test.js), live visualizations (live-view.js),
 * completion/submission (completion.js), and the patched measurement engine
 * (engine/txst-engine.js + speedtest.js + worker) are each built as independent
 * no-bundler modules exposing a `window.*` global. Nothing wired them together
 * for the served page (the e2e harnesses each rolled their own glue). This
 * script is that missing production glue.
 *
 * Flow:
 *   1. pre-test.js auto-mounts on #app (data-pretest="true") and, once the user
 *      acknowledges the data notice + passes validation + auth gating, emits a
 *      `pretest:start` CustomEvent on #app with { building, room, ticket, ssid }.
 *   2. On that event this script mounts the Live_Test_View (LiveView.mount) and
 *      the completion/submission wiring (Completion.wire), constructs the
 *      patched engine (TxstSpeedtest) pointed at the SAME-ORIGIN measurement
 *      backend (/backend/*, which the app proxies to the measurement container
 *      — no CORS, env-portable), wires the engine callbacks through the live
 *      view + completion, and start()s.
 *
 * Metadata handoff: Completion.wire captures the pre-test Location/Ticket from a
 * `pretest:start` event on its `metaSource`. Since pre-test.js's event has
 * already fired by the time we wire Completion, we give Completion a PRIVATE
 * EventTarget as its metaSource and replay the captured detail onto it right
 * after wiring — so Completion reliably has the metadata for the (much later)
 * submission at test end, with no dependency on listener ordering and no
 * re-dispatch onto #app (which would re-enter this handler).
 */
(function () {
  'use strict';

  function fail(mount, message) {
    var err = document.createElement('p');
    err.setAttribute('role', 'alert');
    err.className = 'bootstrap-error';
    err.textContent = message;
    mount.appendChild(err);
  }

  function onStart(mount, detail) {
    // Guard against a double-start (rapid clicks / re-fired events).
    if (mount.getAttribute('data-test-running') === 'true') return;
    mount.setAttribute('data-test-running', 'true');

    var LiveView = window.LiveView;
    var Completion = window.Completion;
    if (!LiveView || !Completion || typeof window.TxstSpeedtest !== 'function') {
      fail(
        mount,
        'The test could not start because required components failed to load.',
      );
      mount.removeAttribute('data-test-running');
      return;
    }

    // Render the live view below the pre-test form.
    var liveHost = document.createElement('div');
    liveHost.id = 'live-host';
    mount.appendChild(liveHost);
    var live = LiveView.mount(liveHost);

    // Give Completion a private metaSource and replay the pre-test metadata onto
    // it, so it has the Location/Ticket for submission at test end without
    // re-dispatching on #app.
    var metaSource = new EventTarget();
    var completion = Completion.wire(live, {
      metaSource: metaSource,
      baseUrl: '', // same-origin POST /api/results
    });
    metaSource.dispatchEvent(new CustomEvent('pretest:start', { detail: detail }));

    // Patched engine pointed at the same-origin measurement backend (proxied).
    var engine = new window.TxstSpeedtest();
    engine.setSelectedServer({
      name: 'measurement',
      server: location.origin + '/backend/',
      dlURL: 'garbage.php',
      ulURL: 'empty.php',
      pingURL: 'empty.php',
      getIpURL: 'getIP.php',
    });

    // Route engine callbacks through both the live view and completion wiring.
    // attach() chains any existing handlers, so calling both is safe.
    live.attach(engine);
    completion.attach(engine);

    try {
      engine.start();
    } catch (e) {
      fail(mount, 'The test could not be started.');
    }
  }

  if (typeof window !== 'undefined') {
    document.addEventListener('DOMContentLoaded', function () {
      var mount = document.getElementById('app');
      if (!mount) return;
      // pre-test.js auto-mounts the form on #app; we add only the
      // start -> engine/live-view glue, listening for its pretest:start event.
      mount.addEventListener('pretest:start', function (e) {
        onStart(mount, (e && e.detail) || {});
      });
    });
  }
})();
