/**
 * Unit tests for the completion / results-submission pure logic (Task 14.4).
 *
 * Covers:
 *  - the submission-body mapping from engine status + Location/Ticket/SSID +
 *    browser telemetry (Req 2.3, 2.4, 3.2, 3.4, 6.2), including missing optional
 *    metrics -> null;
 *  - the completion-view formatting: raw values only, NEVER a letter/word grade
 *    (Req 10.5, 10.8), and loaded-latency avg = mean of the two phases;
 *  - the submit gate (Req 1.10, 1.11).
 *
 * The downloadable Telemetry_Agent link/command has been removed (the browser
 * captures os_info/network_info directly and SSID is user-provided), so there
 * is no longer an agent-download formatting test.
 */
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  buildSubmissionBody,
  extractPublicIp,
  formatCompletionView,
  shouldSubmit,
  type CompletionView,
} from './completion.js';

// Letter/word application-experience grades that must NEVER appear (Req 10.8).
const GRADE_TOKENS = [
  'A+',
  'A',
  'B',
  'C',
  'D',
  'F',
  'excellent',
  'good',
  'fair',
  'poor',
  'bad',
  'great',
  'average',
  'grade',
  'rating',
];

function fullStatus() {
  return {
    testState: 5 as const,
    dlStatus: 123.456,
    ulStatus: 45.678,
    pingStatus: 9.87,
    jitterStatus: 1.234,
    idleLatency: 8.5,
    loadedLatencyDl: 40,
    loadedLatencyUl: 60,
    packetLoss: 0.25,
    dlProgress: 1,
    ulProgress: 1,
    pingProgress: 1,
    elapsedMs: 30000,
    clientIp: '203.0.113.1',
    clientIsp: 'Example ISP',
    clientLog: 'log-line',
  };
}

describe('buildSubmissionBody (Req 2.3, 2.4, 3.2, 3.4)', () => {
  it('maps engine status + Building/Floor/Room to the submission body fields', () => {
    const body = buildSubmissionBody(fullStatus(), {
      building: '816',
      floor: 3,
      room: '101',
      ticket: 'INC-42',
    });
    expect(body).toEqual({
      dl_mbps: 123.456,
      ul_mbps: 45.678,
      ping_ms: 9.87,
      jitter_ms: 1.234,
      idle_latency_ms: 8.5,
      loaded_latency_dl_ms: 40,
      loaded_latency_ul_ms: 60,
      packet_loss_pct: 0.25,
      isp: 'Example ISP',
      // building carries the selected CODE; floor is numeric; room optional.
      building: '816',
      floor: 3,
      room: '101',
      ticket_number: 'INC-42',
      ssid: null,
      os_info: null,
      network_info: null,
      public_ip: '203.0.113.1',
      private_ip: null,
      client_log: 'log-line',
    });
  });

  it('maps clientIp -> public_ip and the pre-test privateIp -> private_ip', () => {
    const body = buildSubmissionBody(
      { ...fullStatus(), clientIp: '198.51.100.7 - AS1234 Example ISP, 5.2 km' },
      { privateIp: '  10.0.0.42  ' },
    );
    // Leading IP token only (ISP suffix stripped).
    expect(body.public_ip).toBe('198.51.100.7');
    // private_ip is trimmed from the pre-test metadata.
    expect(body.private_ip).toBe('10.0.0.42');
  });

  it('defaults public_ip/private_ip to null when absent', () => {
    const body = buildSubmissionBody({ dlStatus: 1 }, {});
    expect(body.public_ip).toBeNull();
    expect(body.private_ip).toBeNull();
  });

  it('maps the pre-test SSID and browser telemetry into the body (Req 6.2)', () => {
    const body = buildSubmissionBody(
      fullStatus(),
      { building: 'Comal', room: '101', ticket: 'INC-42', ssid: '  eduroam  ' },
      { os_info: 'macOS | platform=MacIntel', network_info: 'effectiveType=4g rtt=50' },
    );
    // SSID is trimmed; os_info/network_info pass through from the telemetry arg.
    expect(body.ssid).toBe('eduroam');
    expect(body.os_info).toBe('macOS | platform=MacIntel');
    expect(body.network_info).toBe('effectiveType=4g rtt=50');
  });

  it('defaults SSID and browser telemetry to null when absent (Req 3.4)', () => {
    const body = buildSubmissionBody(fullStatus(), {});
    expect(body.ssid).toBeNull();
    expect(body.os_info).toBeNull();
    expect(body.network_info).toBeNull();
  });

  it('coerces string-valued engine metrics to numbers', () => {
    const body = buildSubmissionBody(
      {
        dlStatus: '10.5' as unknown as number,
        ulStatus: '2.5' as unknown as number,
        pingStatus: '5' as unknown as number,
        jitterStatus: '1' as unknown as number,
        idleLatency: '3' as unknown as number,
        loadedLatencyDl: '4' as unknown as number,
        loadedLatencyUl: '6' as unknown as number,
        packetLoss: '0.5' as unknown as number,
      },
      {},
    );
    expect(body.dl_mbps).toBe(10.5);
    expect(body.ul_mbps).toBe(2.5);
    expect(body.idle_latency_ms).toBe(3);
    expect(body.packet_loss_pct).toBe(0.5);
  });

  it('maps missing optional metrics to null (Req 3.4)', () => {
    const body = buildSubmissionBody(
      {
        dlStatus: 5,
        ulStatus: 6,
        pingStatus: 7,
        jitterStatus: 8,
        // idleLatency / loadedLatency* / packetLoss omitted
      },
      {},
    );
    expect(body.idle_latency_ms).toBeNull();
    expect(body.loaded_latency_dl_ms).toBeNull();
    expect(body.loaded_latency_ul_ms).toBeNull();
    expect(body.packet_loss_pct).toBeNull();
    expect(body.isp).toBeNull();
    expect(body.client_log).toBeNull();
  });

  it('defaults absent building/floor and normalizes blank room/ticket (Req 2.5)', () => {
    // Building is REQUIRED: when absent it is emitted as '' (empty) and floor as
    // null so the server rejects the submission rather than persisting a blank.
    const withNothing = buildSubmissionBody({ dlStatus: 1 }, {});
    expect(withNothing.building).toBe('');
    expect(withNothing.floor).toBeNull();
    expect(withNothing.room).toBeNull();
    expect(withNothing.ticket_number).toBeNull();

    // Blank optional room/ticket normalize to null.
    const withBlanks = buildSubmissionBody(
      { dlStatus: 1 },
      { building: '816', floor: 2, room: '', ticket: '  ' },
    );
    expect(withBlanks.room).toBeNull();
    expect(withBlanks.ticket_number).toBeNull();
  });

  it('emits the building code and numeric floor; trims optional room/ticket', () => {
    const body = buildSubmissionBody(
      { dlStatus: 1 },
      { building: '816', floor: 3, room: ' 101 ', ticket: ' INC-1 ' },
    );
    expect(body.building).toBe('816');
    expect(body.floor).toBe(3);
    expect(body.room).toBe('101');
    expect(body.ticket_number).toBe('INC-1');
  });

  it('defaults absent required metrics to 0 so the body always type-checks', () => {
    const body = buildSubmissionBody({}, {});
    expect(body.dl_mbps).toBe(0);
    expect(body.ul_mbps).toBe(0);
    expect(body.ping_ms).toBe(0);
    expect(body.jitter_ms).toBe(0);
  });

  it('property: optional metrics are numbers when present and null when absent (Req 3.4)', () => {
    fc.assert(
      fc.property(
        fc.option(fc.double({ min: 0, max: 60000, noNaN: true }), { nil: undefined }),
        fc.option(fc.double({ min: 0, max: 100, noNaN: true }), { nil: undefined }),
        (idle, loss) => {
          const body = buildSubmissionBody(
            { dlStatus: 1, idleLatency: idle, packetLoss: loss },
            {},
          );
          if (idle === undefined) expect(body.idle_latency_ms).toBeNull();
          else expect(body.idle_latency_ms).toBe(idle);
          if (loss === undefined) expect(body.packet_loss_pct).toBeNull();
          else expect(body.packet_loss_pct).toBe(loss);
        },
      ),
      { numRuns: 100 },
    );
  });
});

function allDisplays(view: CompletionView): string {
  return view.metrics.map((m) => `${m.label} ${m.display} ${m.unit}`).join(' ');
}

describe('formatCompletionView (Req 10.5, 10.8)', () => {
  it('renders the six raw metrics in display order', () => {
    const view = formatCompletionView(fullStatus());
    expect(view.metrics.map((m) => m.key)).toEqual([
      'downloadMbps',
      'uploadMbps',
      'idleLatencyMs',
      'loadedLatencyAvgMs',
      'jitterMs',
      'packetLossPct',
    ]);
  });

  it('rounds bandwidth/latency/jitter to 2 decimals and packet loss to 1 (Req 1.7, 1.8)', () => {
    const view = formatCompletionView(fullStatus());
    const by = Object.fromEntries(view.metrics.map((m) => [m.key, m.display]));
    expect(by.downloadMbps).toBe('123.46');
    expect(by.uploadMbps).toBe('45.68');
    expect(by.idleLatencyMs).toBe('8.50');
    expect(by.jitterMs).toBe('1.23');
    expect(by.packetLossPct).toBe('0.3');
  });

  it('computes loaded latency avg as the mean of the two phases', () => {
    const view = formatCompletionView(fullStatus()); // dl 40, ul 60 -> 50
    const loaded = view.metrics.find((m) => m.key === 'loadedLatencyAvgMs');
    expect(loaded?.value).toBe(50);
    expect(loaded?.display).toBe('50.00');
  });

  it('reports loaded latency avg as absent when only one phase is measured', () => {
    const view = formatCompletionView({
      dlStatus: 10,
      loadedLatencyDl: 40,
      // loadedLatencyUl missing
    });
    const loaded = view.metrics.find((m) => m.key === 'loadedLatencyAvgMs');
    expect(loaded?.value).toBeNull();
    expect(loaded?.display).toBe('\u2014');
  });

  it('shows an em-dash for unmeasured metrics rather than a grade', () => {
    const view = formatCompletionView({ dlStatus: 10, ulStatus: 5 });
    const loss = view.metrics.find((m) => m.key === 'packetLossPct');
    expect(loss?.display).toBe('\u2014');
  });

  it('never emits a letter/word grade for any metric (Req 10.8)', () => {
    const view = formatCompletionView(fullStatus());
    // No metric object carries a grade-like property.
    for (const m of view.metrics) {
      expect(Object.keys(m)).toEqual(['key', 'label', 'unit', 'value', 'display']);
      // The display value is purely numeric-or-em-dash: parseable float or the dash.
      if (m.display !== '\u2014') {
        expect(Number.isFinite(Number(m.display))).toBe(true);
      }
    }
  });

  it('property: display strings are numeric-or-dash and never a grade token (Req 10.8)', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 100000, noNaN: true }),
        fc.double({ min: 0, max: 100000, noNaN: true }),
        fc.double({ min: 0, max: 60000, noNaN: true }),
        fc.double({ min: 0, max: 60000, noNaN: true }),
        fc.double({ min: 0, max: 60000, noNaN: true }),
        fc.double({ min: 0, max: 100, noNaN: true }),
        (dl, ul, idle, ldl, lul, loss) => {
          const view = formatCompletionView({
            dlStatus: dl,
            ulStatus: ul,
            idleLatency: idle,
            loadedLatencyDl: ldl,
            loadedLatencyUl: lul,
            jitterStatus: 1,
            packetLoss: loss,
          });
          const haystack = allDisplays(view).toLowerCase();
          for (const token of GRADE_TOKENS) {
            expect(haystack.includes(` ${token.toLowerCase()} `)).toBe(false);
          }
          // Every display is either the em-dash or a finite number.
          for (const m of view.metrics) {
            expect(m.display === '\u2014' || Number.isFinite(Number(m.display))).toBe(
              true,
            );
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe('shouldSubmit (Req 1.10, 1.11)', () => {
  it('submits only on a clean, submittable end', () => {
    expect(shouldSubmit(false, true)).toBe(true);
  });

  it('does not submit when aborted', () => {
    expect(shouldSubmit(true, true)).toBe(false);
  });

  it('does not submit when the engine forbids it (error state)', () => {
    expect(shouldSubmit(false, false)).toBe(false);
  });
});

describe('extractPublicIp (leading IP token from getIP.php clientIp)', () => {
  it('returns a bare IPv4 address unchanged', () => {
    expect(extractPublicIp('203.0.113.5')).toBe('203.0.113.5');
  });

  it('extracts the leading IP from an "IP - ISP..." combined string', () => {
    expect(extractPublicIp('203.0.113.5 - AS1234 Some ISP, 12.3 km')).toBe(
      '203.0.113.5',
    );
  });

  it('returns an IPv6 address', () => {
    expect(extractPublicIp('2001:db8::1')).toBe('2001:db8::1');
    expect(extractPublicIp('2001:db8::1 - AS64500 Example v6 ISP')).toBe(
      '2001:db8::1',
    );
  });

  it('returns null for empty, whitespace, or undefined input', () => {
    expect(extractPublicIp('')).toBeNull();
    expect(extractPublicIp('   ')).toBeNull();
    expect(extractPublicIp(undefined)).toBeNull();
    expect(extractPublicIp(null)).toBeNull();
  });

  it('returns null when the string carries no address token', () => {
    expect(extractPublicIp('Unknown ISP, no address')).toBeNull();
  });
});
