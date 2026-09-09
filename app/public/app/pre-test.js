/*
 * Pre-test flow browser bootstrap (Task 14.1).
 *
 * Static asset served under public/app/ (no bundler). It re-implements the
 * pure Start-gating rules from src/ui/pre-test.ts so the served page has no
 * import/build step, and wires them to the DOM:
 *
 *  - a REQUIRED Building type-ahead combobox (input + datalist populated from
 *    the CSV-driven catalog via GET /api/buildings; the user types a name or
 *    abbreviation, which is resolved to the building code that is submitted),
 *    a REQUIRED numeric Floor input, and an OPTIONAL Room text input, validated
 *    client-side with inline messages that block Start (Req 2.1, 2.2, 2.6);
 *  - an auth affordance: in `required` mode Start stays disabled until the user
 *    signs in (link to /auth/login); in `optional` mode a "continue without
 *    signing in" path is offered (Req 5.8, 5.9).
 *
 * The keep-it-simple config seam: the auth mode and ticket pattern are read
 * from `data-*` attributes on the mount element (`#app`), which the server can
 * set when rendering the shell, OR fetched alongside theme tokens. Theme colors
 * come exclusively from the injected `:root` CSS custom properties (see
 * src/theme/render.ts) — this script sets NO colors, only structure/behavior.
 *
 * Task 14.2 (Start control) and 14.4 (inline messaging) consume the same
 * `computeStartBlockers` / `canProceedToStart` seam exported here on
 * `window.PreTest`. Touch-target sizing and responsive stacking are handled in
 * CSS (pre-test.css) and finalized in Task 14.6; this module is layout-agnostic.
 */
(function () {
  'use strict';

  var LOCATION_MAX_LENGTH = 100;

  /**
   * The data categories the notice must enumerate (Req 9.1). Mirrors
   * DATA_CATEGORIES in src/ui/pre-test.ts.
   */
  var DATA_CATEGORIES = [
    {
      id: 'identity',
      label: 'User identity',
      description:
        'Your university sign-in identity (name and email) when you are signed in.',
    },
    {
      id: 'client-ip',
      label: 'Client IP address',
      description: 'The network address your test connects from.',
    },
    {
      id: 'geo-location',
      label: 'Geographic location',
      description: 'Approximate location derived from your connection.',
    },
    {
      id: 'isp',
      label: 'ISP',
      description: 'Your internet service provider, when available.',
    },
    {
      id: 'os-network',
      label: 'Operating system and network information',
      description:
        'Browser, operating system, and network details reported by your device.',
    },
  ];

  // --- Pure validators (mirror src/privacy/metrics.ts + src/ui/pre-test.ts) ---

  /** Location length validation is exact: accepted iff length <= 100. */
  function validateLocationField(s) {
    return s.length <= LOCATION_MAX_LENGTH;
  }

  /** Ticket pattern validation, anchored to the whole string, g/y stripped. */
  function validateTicket(t, p) {
    var source;
    var flags = '';
    if (p instanceof RegExp) {
      source = p.source;
      flags = p.flags.replace(/[gy]/g, '');
    } else {
      source = p;
    }
    var anchored = new RegExp('^(?:' + source + ')$', flags);
    return anchored.test(t);
  }

  /** Floor bounds mirror the server (results-route FLOOR_MIN/FLOOR_MAX). */
  var FLOOR_MIN = -10;
  var FLOOR_MAX = 200;

  /** Building is REQUIRED: a non-empty building code must be selected. */
  function isBuildingSelected(building) {
    return typeof building === 'string' && building.trim() !== '';
  }

  /**
   * Resolve free-typed building text to a building CODE against the catalog.
   *
   * Matching is forgiving so people can type what they know (e.g. "alkek" or
   * the abbreviation "ALK") instead of the full formal name. Order of
   * preference, all case-insensitive and whitespace-trimmed:
   *   1. exact code (the value we ultimately store);
   *   2. exact description;
   *   3. exact abbreviation;
   *   4. a UNIQUE substring match on the description (typing "alkek" resolves
   *      "ALBERT B. ALKEK LIBRARY" when it is the only building containing it);
   *   5. a UNIQUE prefix match on the abbreviation.
   * Returns the resolved code, or '' when the text is empty or does not
   * unambiguously identify a building (Start stays blocked; the server also
   * rejects an unknown code).
   */
  function resolveBuildingCode(text, buildings) {
    var q = String(text == null ? '' : text)
      .trim()
      .toLowerCase();
    if (q === '' || !Array.isArray(buildings)) return '';

    var byCode = null;
    var byDesc = null;
    var byAbbr = null;
    var substrMatches = [];
    for (var i = 0; i < buildings.length; i++) {
      var b = buildings[i];
      if (!b || b.code === undefined || b.code === null) continue;
      var code = String(b.code).toLowerCase();
      var desc = String(b.description || '').toLowerCase();
      var abbr = String(b.abbreviation || '').toLowerCase();
      if (code === q && byCode === null) byCode = b.code;
      if (desc === q && byDesc === null) byDesc = b.code;
      if (abbr !== '' && abbr === q && byAbbr === null) byAbbr = b.code;
      if (desc !== '' && desc.indexOf(q) !== -1) substrMatches.push(b.code);
    }
    if (byCode !== null) return String(byCode);
    if (byDesc !== null) return String(byDesc);
    if (byAbbr !== null) return String(byAbbr);
    // Unique substring match only (ambiguous input does not resolve).
    if (substrMatches.length === 1) return String(substrMatches[0]);
    return '';
  }

  /** Optional Room field: any value up to 100 characters is accepted. */
  function isRoomValid(room) {
    return validateLocationField(room);
  }

  /**
   * Floor is REQUIRED and must be a finite number within [FLOOR_MIN, FLOOR_MAX].
   * The value arrives as the string from the number input.
   */
  function isFloorValid(floor) {
    if (floor === undefined || floor === null) return false;
    var s = String(floor).trim();
    if (s === '') return false;
    var n = Number(s);
    return isFinite(n) && n >= FLOOR_MIN && n <= FLOOR_MAX;
  }

  /** Optional field: empty ticket or no pattern is always valid. */
  function isTicketValid(ticket, pattern) {
    if (ticket === '' || ticket === undefined || ticket === null) return true;
    if (pattern === undefined || pattern === null || pattern === '') return true;
    return validateTicket(ticket, pattern);
  }

  /** Auth gating: allowed iff mode is 'optional' OR the user is authenticated. */
  function canStartTest(mode, isAuthenticated) {
    return mode === 'optional' || isAuthenticated;
  }

  /**
   * Enumerate every reason Start is blocked, in the stable order
   * building -> floor -> room -> auth. Empty means Start is allowed.
   *
   * Building (required, from the list) and Floor (required, numeric) gate Start;
   * Room is optional and only gates when it exceeds the length limit.
   */
  function computeStartBlockers(state) {
    var blockers = [];
    if (!isBuildingSelected(state.building)) blockers.push('building-required');
    if (!isFloorValid(state.floor)) blockers.push('floor-required');
    if (!isRoomValid(state.room || '')) blockers.push('room-too-long');
    if (!canStartTest(state.authMode, state.isAuthenticated)) {
      blockers.push('auth-required');
    }
    return blockers;
  }

  function canProceedToStart(state) {
    return computeStartBlockers(state).length === 0;
  }

  var BLOCKER_MESSAGES = {
    'building-required': 'Type to search and select a building.',
    'floor-required':
      'Floor is required and must be a number (' + FLOOR_MIN + ' to ' + FLOOR_MAX + ').',
    'room-too-long': 'Room must be at most 100 characters.',
    'auth-required': 'Sign in to start a test.',
  };

  // --- Config seam: read auth mode + ticket pattern from the mount element ---

  /**
   * Read pre-test config from the mount's data-* attributes. Kept intentionally
   * simple; the server can also deliver these via an endpoint (the same seam as
   * GET /api/theme). Unknown/absent auth mode fails safe to 'required'.
   */
  function readConfig(mount) {
    var rawMode = (mount.getAttribute('data-auth-mode') || '').toLowerCase();
    var authMode = rawMode === 'optional' ? 'optional' : 'required';
    var isAuthenticated = mount.getAttribute('data-authenticated') === 'true';
    var ticketPattern = mount.getAttribute('data-ticket-pattern') || '';
    // Optional pre-seeded building list (JSON array of {code, description})
    // via a data-* attribute, so tests/harness can mount without a network
    // fetch. When absent, mountPreTest fetches GET /api/buildings.
    var buildings = null;
    var raw = mount.getAttribute('data-buildings');
    if (raw) {
      try {
        var parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) buildings = parsed;
      } catch (e) {
        buildings = null;
      }
    }
    return {
      authMode: authMode,
      isAuthenticated: isAuthenticated,
      ticketPattern: ticketPattern,
      buildings: buildings,
    };
  }

  /** URL of the building catalog endpoint (mirrors GET /api/theme pattern). */
  var BUILDINGS_ENDPOINT = '/api/buildings';

  /**
   * Fetch the building catalog. Returns a Promise resolving to an array of
   * {code, description, ...}. Resolves to [] on any error so the form still
   * renders (Start stays blocked until a building can be selected).
   */
  function fetchBuildings(fetchImpl) {
    var doFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!doFetch) return Promise.resolve([]);
    return doFetch(BUILDINGS_ENDPOINT, { credentials: 'same-origin' })
      .then(function (res) {
        if (!res || !res.ok) return { buildings: [] };
        return res.json();
      })
      .then(function (data) {
        return data && Array.isArray(data.buildings) ? data.buildings : [];
      })
      .catch(function () {
        return [];
      });
  }

  // --- DOM rendering / wiring ---------------------------------------------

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

  function labeledInput(id, labelText, testid, inputAttrs) {
    var attrs = {
      id: id,
      type: 'text',
      class: 'pretest-input',
      'data-testid': testid,
    };
    if (inputAttrs) {
      Object.keys(inputAttrs).forEach(function (k) {
        attrs[k] = inputAttrs[k];
      });
    }
    var input = el('input', attrs);
    var msg = el('p', {
      class: 'pretest-field__message',
      'data-testid': testid + '-message',
      role: 'alert',
      hidden: 'hidden',
    });
    var field = el('div', { class: 'pretest-field' }, [
      el('label', { class: 'pretest-field__label', for: id, text: labelText }),
      input,
      msg,
    ]);
    return { field: field, input: input, msg: msg };
  }

  /**
   * A labeled type-ahead combobox: a free-text <input> bound to a <datalist> of
   * building suggestions. Lets people type what they know (e.g. "alkek") and
   * pick from the browser's native filtered suggestions, instead of scrolling a
   * long <select>. The typed text is resolved back to a building CODE by the
   * caller (see resolveBuildingCode). Returns { field, input, list, msg } where
   * `input` is the text input and `list` is the <datalist> to populate.
   */
  function labeledCombobox(id, labelText, testid, placeholder) {
    var listId = id + '-list';
    var input = el('input', {
      id: id,
      type: 'text',
      class: 'pretest-input',
      'data-testid': testid,
      list: listId,
      placeholder: placeholder || '',
      autocomplete: 'off',
      // Improves iOS/Android and desktop UX for a name lookup.
      autocapitalize: 'characters',
      spellcheck: 'false',
    });
    var list = el('datalist', { id: listId, 'data-testid': testid + '-list' });
    var msg = el('p', {
      class: 'pretest-field__message',
      'data-testid': testid + '-message',
      role: 'alert',
      hidden: 'hidden',
    });
    var field = el('div', { class: 'pretest-field' }, [
      el('label', { class: 'pretest-field__label', for: id, text: labelText }),
      input,
      list,
      msg,
    ]);
    return { field: field, input: input, list: list, msg: msg };
  }

  /**
   * Populate a building <datalist> with one <option> per catalog building,
   * sorted alphabetically by Description (case-insensitive). Each option's value
   * is the Description so the browser's type-ahead filters on the name people
   * recognize; when an abbreviation exists it is shown as the option label so
   * typing/scanning by abbreviation is possible too. The building CODE is not
   * the option value (datalist has no separate value/label like <select>); the
   * caller resolves the typed Description/abbreviation back to a code.
   */
  function populateBuildingOptions(list, buildings) {
    // Clear any prior options (re-population is idempotent).
    while (list.firstChild) list.removeChild(list.firstChild);
    var sorted = (buildings || [])
      .filter(function (b) {
        return b && b.code !== undefined && b.code !== null;
      })
      .slice()
      .sort(function (a, b) {
        var da = (a.description || String(a.code)).toLowerCase();
        var db = (b.description || String(b.code)).toLowerCase();
        if (da < db) return -1;
        if (da > db) return 1;
        return 0;
      });
    sorted.forEach(function (b) {
      var desc = b.description || String(b.code);
      var opt = el('option', { value: desc });
      // A visible label helps users match by abbreviation in supporting
      // browsers; harmless where the label is ignored.
      if (b.abbreviation) opt.setAttribute('label', desc + ' (' + b.abbreviation + ')');
      list.appendChild(opt);
    });
  }

  function setMessage(msgEl, text) {
    if (text) {
      msgEl.textContent = text;
      msgEl.removeAttribute('hidden');
    } else {
      msgEl.textContent = '';
      msgEl.setAttribute('hidden', 'hidden');
    }
  }

  /**
   * Mount the pre-test flow into `mount`. Returns a small controller exposing
   * the current state + the pure gate, so Task 14.2/14.4/e2e can drive it.
   */
  function mountPreTest(mount, options) {
    options = options || {};
    var cfg = readConfig(mount);

    var state = {
      // building holds the RESOLVED building CODE (required, from the list).
      building: '',
      // buildingText holds the raw text the user typed into the combobox.
      buildingText: '',
      // floor holds the entered floor number as a string (required, numeric).
      floor: '',
      // room is optional free text.
      room: '',
      ticketPattern: cfg.ticketPattern,
      authMode: cfg.authMode,
      isAuthenticated: cfg.isAuthenticated,
    };

    // Building is a REQUIRED type-ahead combobox populated from the CSV-driven
    // catalog. People type what they know (e.g. "alkek" or the abbreviation);
    // the typed text is resolved to the building CODE that gets submitted.
    var building = labeledCombobox(
      'pretest-building',
      'Building',
      'building-input',
      'Type to search buildings…',
    );
    // The catalog the typed text is resolved against; set once buildings load.
    var buildingCatalogList = [];
    // Floor is a REQUIRED numeric input.
    var floor = labeledInput('pretest-floor', 'Floor', 'floor-input', {
      type: 'number',
      inputmode: 'numeric',
      step: '1',
      min: String(FLOOR_MIN),
      max: String(FLOOR_MAX),
    });
    // Room is an OPTIONAL free-text input.
    var room = labeledInput('pretest-room', 'Room (optional)', 'room-input');

    var startBtn = el('button', {
      type: 'button',
      class: 'pretest-btn pretest-start',
      'data-testid': 'start-button',
      text: 'Start test',
    });

    // Auth affordance (Req 5.8, 5.9). The OAuth/sign-in flow stays fully wired,
    // but the UI is only shown when auth is ENABLED (authMode === 'required').
    // In 'optional' mode auth is not enabled, so no sign-in UI is rendered even
    // though the /auth/* routes remain available for future use.
    var authArea = el('div', { class: 'pretest-auth', 'data-testid': 'auth-area' });
    if (cfg.authMode === 'required' && !cfg.isAuthenticated) {
      authArea.appendChild(
        el('a', {
          class: 'pretest-btn pretest-auth__signin',
          'data-testid': 'sign-in-link',
          href: '/auth/login',
          text: 'Sign in to start',
        }),
      );
    }

    // Short header block: title + one-line subtitle (structure only; colors
    // come from the injected :root theme tokens via pre-test.css).
    var header = el('div', { class: 'pretest-form__header' }, [
      el('h2', {
        class: 'pretest-form__title',
        text: 'Run a speed test',
      }),
      el('p', {
        class: 'pretest-form__subtitle',
        text: 'Select the building and floor for this test. Room is optional.',
      }),
    ]);

    // Building + Floor + Room lay out in columns on wider screens (Room spans
    // the full width); they collapse to a single column on narrow viewports.
    var grid = el('div', { class: 'pretest-grid' }, [
      building.field,
      floor.field,
      room.field,
    ]);

    var form = el('div', { class: 'pretest-form', 'data-testid': 'pretest-form' }, [
      header,
      grid,
      authArea,
      startBtn,
    ]);

    function refresh() {
      var blockers = computeStartBlockers(state);
      // Only show the building/floor "required" messages once the user has
      // interacted (touched) that field, so the form doesn't shout on load.
      var buildingMsg = '';
      if (state.buildingTouched && blockers.indexOf('building-required') !== -1) {
        // Distinguish "nothing typed yet" from "typed text matches no building".
        buildingMsg =
          (state.buildingText || '').trim() === ''
            ? BLOCKER_MESSAGES['building-required']
            : 'No matching building. Pick one from the list.';
      }
      setMessage(building.msg, buildingMsg);
      setMessage(
        floor.msg,
        state.floorTouched && blockers.indexOf('floor-required') !== -1
          ? BLOCKER_MESSAGES['floor-required']
          : '',
      );
      setMessage(
        room.msg,
        blockers.indexOf('room-too-long') !== -1
          ? BLOCKER_MESSAGES['room-too-long']
          : '',
      );

      var allowed = blockers.length === 0;
      startBtn.disabled = !allowed;
      startBtn.setAttribute('aria-disabled', allowed ? 'false' : 'true');
      if (blockers.length) {
        startBtn.setAttribute('title', BLOCKER_MESSAGES[blockers[0]] || '');
      } else {
        startBtn.removeAttribute('title');
      }
    }

    // Resolve the typed/selected text to a building code on every change. Using
    // both 'input' (typing + picking a datalist suggestion) and 'change' (blur)
    // keeps state in sync and lets Start enable as soon as the text resolves.
    function onBuildingInput() {
      state.buildingText = building.input.value;
      state.building = resolveBuildingCode(building.input.value, buildingCatalogList);
      state.buildingTouched = true;
      refresh();
    }
    building.input.addEventListener('input', onBuildingInput);
    building.input.addEventListener('change', onBuildingInput);
    floor.input.addEventListener('input', function (e) {
      state.floor = e.target.value;
      state.floorTouched = true;
      refresh();
    });
    room.input.addEventListener('input', function (e) {
      state.room = e.target.value;
      refresh();
    });

    startBtn.addEventListener('click', function () {
      // Mark required fields touched so their messages appear if still blocked.
      state.buildingTouched = true;
      state.floorTouched = true;
      refresh();
      if (!canProceedToStart(state)) return;
      // Emit the selected building CODE and the numeric floor. Room is optional
      // (null when blank). Ticket / SSID / Private-LAN-IP are no longer
      // collected in the UI and are emitted as null so completion.js and the
      // results API (which still accept those columns) keep working unchanged.
      var roomValue = (state.room || '').trim();
      mount.dispatchEvent(
        new CustomEvent('pretest:start', {
          detail: {
            building: state.building,
            floor: Number(String(state.floor).trim()),
            room: roomValue === '' ? null : roomValue,
            ticket: null,
            ssid: null,
            privateIp: null,
          },
        }),
      );
    });

    mount.appendChild(form);
    refresh();

    // Populate the Building dropdown. Prefer an injected list (options.buildings
    // or a data-buildings attribute) for synchronous mounting in tests; else
    // fetch GET /api/buildings. Start stays blocked until a building is chosen.
    function applyBuildings(buildings) {
      buildingCatalogList = Array.isArray(buildings) ? buildings : [];
      populateBuildingOptions(building.list, buildingCatalogList);
      // Re-resolve any text already typed before the list arrived.
      if (state.buildingText) {
        state.building = resolveBuildingCode(state.buildingText, buildingCatalogList);
      }
      refresh();
    }

    var injected = options.buildings || cfg.buildings;
    if (Array.isArray(injected)) {
      applyBuildings(injected);
    } else {
      fetchBuildings(options.fetchImpl).then(applyBuildings);
    }

    return {
      getState: function () {
        return state;
      },
      canProceedToStart: function () {
        return canProceedToStart(state);
      },
      refresh: refresh,
    };
  }

  // Expose the pure seam for Task 14.2/14.4 and e2e assertions.
  var api = {
    DATA_CATEGORIES: DATA_CATEGORIES,
    LOCATION_MAX_LENGTH: LOCATION_MAX_LENGTH,
    FLOOR_MIN: FLOOR_MIN,
    FLOOR_MAX: FLOOR_MAX,
    isBuildingSelected: isBuildingSelected,
    resolveBuildingCode: resolveBuildingCode,
    isFloorValid: isFloorValid,
    isRoomValid: isRoomValid,
    isTicketValid: isTicketValid,
    canStartTest: canStartTest,
    computeStartBlockers: computeStartBlockers,
    canProceedToStart: canProceedToStart,
    mountPreTest: mountPreTest,
  };

  if (typeof window !== 'undefined') {
    window.PreTest = api;
    document.addEventListener('DOMContentLoaded', function () {
      var mount = document.getElementById('app');
      if (mount && mount.getAttribute('data-pretest') === 'true') {
        mountPreTest(mount);
      }
    });
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();
