/*
 * Pre-test flow browser bootstrap (Task 14.1).
 *
 * Static asset served under public/app/ (no bundler). It re-implements the
 * pure Start-gating rules from src/ui/pre-test.ts so the served page has no
 * import/build step, and wires them to the DOM:
 *
 *  - a data-collection notice modal enumerating each collected category, whose
 *    Acknowledge control unlocks the flow (Req 9.1, 9.2);
 *  - building / room / ticket inputs validated client-side (length + configured
 *    pattern) with inline messages that block Start (Req 2.1, 2.2, 2.6, 2.7);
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

  function isBuildingValid(building) {
    return validateLocationField(building);
  }

  function isRoomValid(room) {
    return validateLocationField(room);
  }

  /** Optional field: empty ticket or no pattern is always valid. */
  function isTicketValid(ticket, pattern) {
    if (ticket === '') return true;
    if (pattern === undefined || pattern === null || pattern === '') return true;
    return validateTicket(ticket, pattern);
  }

  /** Auth gating: allowed iff mode is 'optional' OR the user is authenticated. */
  function canStartTest(mode, isAuthenticated) {
    return mode === 'optional' || isAuthenticated;
  }

  /**
   * Enumerate every reason Start is blocked, in the stable order
   * notice -> building -> room -> ticket -> auth. Empty means Start is allowed.
   */
  function computeStartBlockers(state) {
    var blockers = [];
    if (!state.noticeAcknowledged) blockers.push('notice-not-acknowledged');
    if (!isBuildingValid(state.building)) blockers.push('building-too-long');
    if (!isRoomValid(state.room)) blockers.push('room-too-long');
    if (!isTicketValid(state.ticket, state.ticketPattern)) {
      blockers.push('ticket-format');
    }
    if (!canStartTest(state.authMode, state.isAuthenticated)) {
      blockers.push('auth-required');
    }
    return blockers;
  }

  function canProceedToStart(state) {
    return computeStartBlockers(state).length === 0;
  }

  var BLOCKER_MESSAGES = {
    'notice-not-acknowledged':
      'Please acknowledge the data-collection notice before starting.',
    'building-too-long': 'Building must be at most 100 characters.',
    'room-too-long': 'Room must be at most 100 characters.',
    'ticket-format': 'Ticket number does not match the required format.',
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
    return {
      authMode: authMode,
      isAuthenticated: isAuthenticated,
      ticketPattern: ticketPattern,
    };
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

  function renderNoticeModal(onAcknowledge) {
    var list = el('ul', { class: 'pretest-notice__list' });
    DATA_CATEGORIES.forEach(function (cat) {
      list.appendChild(
        el('li', { class: 'pretest-notice__item', 'data-category': cat.id }, [
          el('span', { class: 'pretest-notice__label', text: cat.label }),
          el('span', {
            class: 'pretest-notice__desc',
            text: cat.description,
          }),
        ]),
      );
    });

    var ackBtn = el('button', {
      type: 'button',
      class: 'pretest-btn pretest-notice__ack',
      'data-testid': 'notice-acknowledge',
      text: 'Acknowledge and continue',
    });
    ackBtn.addEventListener('click', onAcknowledge);

    var dialog = el(
      'div',
      {
        class: 'pretest-notice__dialog',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': 'pretest-notice-title',
      },
      [
        el('h2', {
          id: 'pretest-notice-title',
          class: 'pretest-notice__title',
          text: 'Before you start: data we collect',
        }),
        el('p', {
          class: 'pretest-notice__intro',
          text: 'Running a test collects the following categories of data:',
        }),
        list,
        ackBtn,
      ],
    );

    return el(
      'div',
      {
        class: 'pretest-notice__backdrop',
        'data-testid': 'notice-modal',
      },
      [dialog],
    );
  }

  function labeledInput(id, labelText, testid) {
    var input = el('input', {
      id: id,
      type: 'text',
      class: 'pretest-input',
      'data-testid': testid,
    });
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
  function mountPreTest(mount) {
    var cfg = readConfig(mount);

    var state = {
      noticeAcknowledged: false,
      building: '',
      room: '',
      ticket: '',
      ticketPattern: cfg.ticketPattern,
      authMode: cfg.authMode,
      isAuthenticated: cfg.isAuthenticated,
    };

    var building = labeledInput('pretest-building', 'Building', 'building-input');
    var room = labeledInput('pretest-room', 'Room', 'room-input');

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
        text: 'Optionally tag this test to a building, room, or support ticket.',
      }),
    ]);

    // Building + Room lay out side by side in two columns on wider screens.
    var grid = el('div', { class: 'pretest-grid' }, [building.field, room.field]);

    var form = el('div', { class: 'pretest-form', 'data-testid': 'pretest-form' }, [
      header,
      grid,
      authArea,
      startBtn,
    ]);

    function refresh() {
      var blockers = computeStartBlockers(state);
      setMessage(
        building.msg,
        blockers.indexOf('building-too-long') !== -1
          ? BLOCKER_MESSAGES['building-too-long']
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

    building.input.addEventListener('input', function (e) {
      state.building = e.target.value;
      refresh();
    });
    room.input.addEventListener('input', function (e) {
      state.room = e.target.value;
      refresh();
    });

    startBtn.addEventListener('click', function () {
      if (!canProceedToStart(state)) return;
      // Ticket number, Wi-Fi SSID, and Private/LAN IP are no longer collected
      // in the UI. They remain in the event detail as null so completion.js and
      // the results API (which still accept these columns) keep working
      // unchanged.
      mount.dispatchEvent(
        new CustomEvent('pretest:start', {
          detail: {
            building: state.building,
            room: state.room,
            ticket: null,
            ssid: null,
            privateIp: null,
          },
        }),
      );
    });

    var notice = renderNoticeModal(function () {
      state.noticeAcknowledged = true;
      if (notice.parentNode) notice.parentNode.removeChild(notice);
      refresh();
    });

    mount.appendChild(form);
    mount.appendChild(notice);
    refresh();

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
    isBuildingValid: isBuildingValid,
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
