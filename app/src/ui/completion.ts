/**
 * Completion / results-submission pure logic (Task 14.4).
 *
 * When a test ends cleanly (non-aborted and submittable per the engine's
 * `canSubmitResult()`), the Live_Test_View builds the typed results submission
 * body from the last engine status tick plus the pre-test Location/Ticket, POSTs
 * it to `POST /api/results`, and — on `201 { id }` — renders a completion view
 * showing the final metrics as RAW values with NO letter/word grades (Req 10.5,
 * 10.8) alongside the Telemetry_Agent download link with the returned
 * `test_result_id` embedded (Req 6.1, 6.3).
 *
 * This module owns the **pure**, DOM-free decision surface shared with the
 * browser bootstrap (`public/app/completion.js` re-implements the same rules for
 * the no-bundler static asset) so the body mapping, the no-grade display
 * formatting, and the agent-link construction are directly unit-testable and
 * cannot drift between the two. Nothing here touches the DOM, the network, or
 * the filesystem — the browser layer owns rendering and the actual `fetch`.
 *
 *  - {@link buildSubmissionBody} maps a raw engine status tick + the pre-test
 *    Location/Ticket/SSID + in-browser telemetry onto the submission body the
 *    API expects (Req 2.3, 2.4, 3.2, 3.4, 6.2). Present numeric metrics pass
 *    through as numbers; unmeasured optional metrics map to `null`.
 *  - {@link formatCompletionView} projects the final status onto the six raw
 *    display values (download, upload, idle latency, loaded-latency average,
 *    jitter, packet loss) with fixed decimals and NO grades (Req 10.5, 10.8).
 *
 * The downloadable Telemetry_Agent affordance has been removed: the browser now
 * captures `os_info`/`network_info` directly (see src/agent/collectors.ts) and
 * the SSID is user-provided in the pre-test form, so no download link/command
 * is surfaced on completion.
 *
 * Requirements: 2.3, 2.4, 9.1, 10.5, 10.8, 6.2
 */

import type { EngineStatus, ResultsSubmissionBody } from '../types.js';
import { loadedLatencyAvg } from '../engine/index.js';

/**
 * The Location/Ticket/SSID metadata gathered by the pre-test flow (Task 14.1),
 * emitted on the `pretest:start` CustomEvent detail and carried through to
 * submission so the completed Test_Result is tagged with its Location,
 * Ticket_Number, and optional Wi-Fi SSID (Req 2.3, 2.4, 6.2).
 *
 * Fields are optional/blank when the user provided none (Req 2.5); blanks
 * normalize to `null` in {@link buildSubmissionBody}.
 */
export interface PreTestMetadata {
  /** Selected building CODE (CSV "Property"); required by the form. */
  building?: string | null;
  /** Floor number as entered; required by the form. */
  floor?: number | string | null;
  room?: string | null;
  ticket?: string | null;
  ssid?: string | null;
  /** Optional user-provided Private / LAN IP (never gates Start). */
  privateIp?: string | null;
}

/**
 * The typed submission body the browser POSTs to `POST /api/results`. Extends
 * {@link ResultsSubmissionBody} with the browser-captured telemetry fields that
 * map to the existing `ssid`/`network_info`/`os_info` columns (Req 6.2). The
 * browser supplies these directly (no downloadable agent); the SSID is
 * user-provided, `os_info`/`network_info` are read from the navigator.
 */
export interface BrowserSubmissionBody extends Omit<ResultsSubmissionBody, 'floor'> {
  /**
   * Floor as captured from the pre-test form. On the wire this is a number, but
   * the browser emits `null` when the user left it blank so the server rejects
   * the required field rather than receiving `NaN` (which is not valid JSON and
   * would serialize to `null` anyway).
   */
  floor: number | null;
  ssid: string | null;
  os_info: string | null;
  network_info: string | null;
  /** Client public IP parsed from the engine `clientIp` (getIP.php); null if absent. */
  public_ip: string | null;
  /** Optional user-provided Private / LAN IP; null if not entered. */
  private_ip: string | null;
}

/**
 * Coerce a possibly-string engine metric to a finite number, or `null`.
 *
 * The stock LibreSpeed engine reports numeric status fields as strings; the
 * typed surface normalizes to numbers. Absent/blank/non-finite values map to
 * `null` so an unmeasured optional metric persists as null rather than `0` or
 * `NaN` (Req 3.4).
 */
function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Coerce a required metric to a finite number, defaulting to `0` when absent.
 *
 * `dl_mbps`, `ul_mbps`, `ping_ms`, and `jitter_ms` are non-nullable in the
 * submission body; an unmeasured value defaults to `0` so the body always
 * type-checks (the server clamps/validates ranges, Req 2.2).
 */
function numOrZero(v: unknown): number {
  const n = numOrNull(v);
  return n === null ? 0 : n;
}

/** Trim a location/ticket string; blank or absent normalizes to `null` (Req 2.5). */
function strOrNull(v: string | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  const t = String(v).trim();
  return t === '' ? null : t;
}

/** Matches a bare IPv4 token (loose; the server does not re-parse this). */
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
/** Matches an IPv6 token (must contain at least two colons). */
const IPV6_RE = /^[0-9a-f:]+:[0-9a-f:]*$/i;

/** Return `true` when `token` looks like an IPv4 or IPv6 address. */
function looksLikeIp(token: string): boolean {
  if (!token) return false;
  if (IPV4_RE.test(token)) return true;
  return token.includes(':') && IPV6_RE.test(token);
}

/**
 * Extract the LEADING IP token from the engine status `clientIp` string
 * (`data.processedString` from getIP.php). Handles a bare address, an
 * `"IP - ISP..."` combined string (ISP info enabled), and empty/undefined.
 * Returns `null` when no address is found. Pure; never throws.
 */
export function extractPublicIp(clientIp: string | null | undefined): string | null {
  if (clientIp === null || clientIp === undefined) return null;
  const s = String(clientIp).trim();
  if (s === '') return null;
  // Drop the ISP suffix (after ` - `) then tokenize on whitespace.
  const head = s.split(' - ')[0] ?? s;
  for (const raw of head.split(/\s+/)) {
    const token = raw.trim();
    if (looksLikeIp(token)) return token;
  }
  return null;
}

/**
 * Build the {@link BrowserSubmissionBody} from the last engine status tick, the
 * pre-test Location/Ticket/SSID metadata, and in-browser telemetry (Req 2.3,
 * 2.4, 3.2, 3.4, 6.2).
 *
 * Mapping (design.md, component 2 — client-supplied body only):
 *  - `dlStatus`/`ulStatus`/`pingStatus`/`jitterStatus` → the four required
 *    numeric metrics (default `0` when unmeasured).
 *  - `idleLatency`/`loadedLatencyDl`/`loadedLatencyUl`/`packetLoss` → the
 *    nullable optional metrics (`null` when unmeasured, Req 3.4).
 *  - `clientIsp` → `isp` (nullable; only present when the backend reported it).
 *  - the pre-test `building`/`room`/`ticket`/`ssid` → `building`/`room`/
 *    `ticket_number`/`ssid` (blank → null, Req 2.5).
 *  - browser telemetry `os_info`/`network_info` → the like-named columns
 *    (null when the navigator could not supply them).
 *  - `clientIp` → `public_ip` via {@link extractPublicIp} (leading IP token);
 *    the pre-test `privateIp` → `private_ip` (null when not entered).
 *  - `clientLog` → `client_log` (nullable).
 *
 * `ip`, `ua`, and User_Attributes are intentionally omitted: the server takes
 * them from the request/session, never from this body (design.md; Req 3.5, 5.5,
 * 9.6). Location/Ticket/SSID come exclusively from `meta`, never the server.
 * The function is pure and total.
 *
 * @param status The final engine status tick (may carry string-valued metrics).
 * @param meta The Location/Ticket/SSID metadata from the pre-test flow.
 * @param telemetry Browser-captured os_info/network_info (each null when absent).
 * @returns The typed submission body ready to `POST /api/results`.
 */
export function buildSubmissionBody(
  status: Partial<EngineStatus> & {
    clientIsp?: string | null;
    clientLog?: string | null;
  },
  meta: PreTestMetadata = {},
  telemetry: { os_info?: string | null; network_info?: string | null } = {},
): BrowserSubmissionBody {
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
    // `building` carries the selected building CODE; the server resolves it to
    // the building's details. Blank normalizes to '' (the server rejects it as
    // a required field). `floor` is a number (NaN when unset -> server rejects).
    building: strOrNull(meta.building) ?? '',
    floor: meta.floor == null || meta.floor === '' ? null : Number(meta.floor),
    room: strOrNull(meta.room),
    ticket_number: strOrNull(meta.ticket),
    ssid: strOrNull(meta.ssid),
    os_info: telemetry.os_info ?? null,
    network_info: telemetry.network_info ?? null,
    public_ip: extractPublicIp(status.clientIp),
    private_ip: strOrNull(meta.privateIp),
    client_log: strOrNull(status.clientLog),
  };
}

/**
 * One row of the completion view: a labeled raw metric with its unit and a
 * pre-formatted string value. Intentionally carries NO grade field of any kind
 * (Req 10.8) — the completion view surfaces raw technical metrics only.
 */
export interface CompletionMetric {
  /** Stable key for the metric (used for test ids / lookups). */
  key:
    | 'downloadMbps'
    | 'uploadMbps'
    | 'idleLatencyMs'
    | 'loadedLatencyAvgMs'
    | 'jitterMs'
    | 'packetLossPct';
  /** Human-facing label. */
  label: string;
  /** Unit suffix (`Mbps`, `ms`, `%`). */
  unit: string;
  /** Raw numeric value, or `null` when the metric was not measured. */
  value: number | null;
  /** Pre-formatted display string (fixed decimals), or `'—'` when absent. */
  display: string;
}

/**
 * The final completion display: the six raw metrics shown on completion (Req
 * 10.5), each formatted with the decimals Req 1.7/1.8 mandate. There is no
 * grade anywhere in this structure (Req 10.8).
 */
export interface CompletionView {
  metrics: CompletionMetric[];
}

/** Placeholder shown when a metric was not measured. */
const ABSENT = '\u2014'; // em dash

/**
 * Format a raw value to `decimals` fixed places, or the absent placeholder.
 * Never produces a letter/word grade — only the numeric string (Req 10.8).
 */
function fmt(value: number | null, decimals: number): string {
  if (value === null || !Number.isFinite(value)) return ABSENT;
  return value.toFixed(decimals);
}

/**
 * Project the final engine status onto the completion view's six raw metrics
 * (Req 10.5) with NO grades (Req 10.8).
 *
 * Bandwidth/latency/jitter are rounded to 2 decimals and packet loss to 1
 * decimal (Req 1.7, 1.8). The loaded-latency average is the mean of the
 * download- and upload-phase loaded latencies via {@link loadedLatencyAvg}, and
 * is reported only when BOTH phase latencies are present (otherwise `null`, so
 * the view shows a not-measured state rather than a misleading half-mean).
 *
 * The returned structure is grade-free by construction: it exposes only
 * `label`, `unit`, `value`, and a numeric `display` string. Pure and total.
 *
 * @param status The final engine status tick.
 * @returns The completion view metrics in display order.
 */
export function formatCompletionView(
  status: Partial<
    Pick<
      EngineStatus,
      | 'dlStatus'
      | 'ulStatus'
      | 'idleLatency'
      | 'loadedLatencyDl'
      | 'loadedLatencyUl'
      | 'jitterStatus'
      | 'packetLoss'
    >
  >,
): CompletionView {
  const dl = numOrNull(status.loadedLatencyDl);
  const ul = numOrNull(status.loadedLatencyUl);
  const loadedAvg = dl !== null && ul !== null ? loadedLatencyAvg(dl, ul) : null;

  const metrics: CompletionMetric[] = [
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
  ];

  return { metrics };
}

/**
 * Decide whether a finished test may be submitted (Req 1.10, 1.11).
 *
 * A result is submittable only when the run ended cleanly: it was not aborted
 * AND the engine reports no error (`canSubmitResult() === true`). On an error /
 * abort the completion view shows the engine's message and submits nothing.
 *
 * @param aborted Whether the engine ended in an aborted state.
 * @param canSubmit The engine's `canSubmitResult()` verdict.
 * @returns `true` iff the typed result should be POSTed to `/api/results`.
 */
export function shouldSubmit(aborted: boolean, canSubmit: boolean): boolean {
  return !aborted && canSubmit === true;
}
