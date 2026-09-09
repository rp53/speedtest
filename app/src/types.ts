/**
 * Shared TypeScript types for the TXST Speedtest Portal application service.
 *
 * These types are consumed across the module boundaries (engine, api, db, ui)
 * so the extended engine status object and the results submission body have a
 * single canonical definition.
 *
 * See design.md:
 *  - "Engine status object (extended)" (component 1)
 *  - "Results Submission API" request body (component 2)
 */

/**
 * The engine test state. Mirrors the LibreSpeed `Speedtest` state machine,
 * extended so the UI can map states to stepper phases (see `phaseForState`).
 *
 *  0 = not started, 1 = starting, 2 = download, 3 = ping/jitter,
 *  4 = upload, 5 = finished, -1 = aborted
 */
export type EngineTestState = -1 | 0 | 1 | 2 | 3 | 4 | 5;

/**
 * Extended engine status object emitted by the patched Speed_Test_Engine on
 * every live-update tick (interval <= 1s). Extends the stock LibreSpeed status
 * with idle/loaded latency, packet loss, and elapsed time.
 *
 * Numeric fields are reported as strings-or-numbers in the stock engine; here
 * we normalize to numbers for the typed surface. Values that have not yet been
 * measured are `null`.
 */
export interface EngineStatus {
  /** Current test state (see EngineTestState). */
  testState: EngineTestState;
  /** Download bandwidth in Mbps (in-progress or final). */
  dlStatus: number | null;
  /** Upload bandwidth in Mbps (in-progress or final). */
  ulStatus: number | null;
  /** Ping latency in ms. */
  pingStatus: number | null;
  /** Jitter in ms. */
  jitterStatus: number | null;
  /** Idle latency measured before load, in ms. */
  idleLatency: number | null;
  /** Loaded latency during the download phase, in ms. */
  loadedLatencyDl: number | null;
  /** Loaded latency during the upload phase, in ms. */
  loadedLatencyUl: number | null;
  /** Packet loss over the test, as a percentage [0, 100]. */
  packetLoss: number | null;
  /** Download phase progress [0, 1]. */
  dlProgress: number;
  /** Upload phase progress [0, 1]. */
  ulProgress: number;
  /** Ping phase progress [0, 1]. */
  pingProgress: number;
  /** Elapsed test time in ms. */
  elapsedMs: number;
  /** Client IP captured from getIP.php. */
  clientIp: string | null;
}

/**
 * Results submission body for `POST /api/results`.
 *
 * All metric fields are numeric; optional fields are nullable per Req 3.4.
 * `ip`, `ua`, and User_Attributes are taken server-side and are intentionally
 * NOT part of this client-supplied body (design.md, component 2).
 */
export interface ResultsSubmissionBody {
  /** Download bandwidth in Mbps (0.00 .. 100000.00). */
  dl_mbps: number;
  /** Upload bandwidth in Mbps (0.00 .. 100000.00). */
  ul_mbps: number;
  /** Ping latency in ms (0.00 .. 60000.00). */
  ping_ms: number;
  /** Jitter in ms (0.00 .. 60000.00). */
  jitter_ms: number;
  /** Idle latency in ms; null if not measured. */
  idle_latency_ms: number | null;
  /** Loaded latency during download in ms; null if not measured. */
  loaded_latency_dl_ms: number | null;
  /** Loaded latency during upload in ms; null if not measured. */
  loaded_latency_ul_ms: number | null;
  /** Packet loss percentage (0.0 .. 100.0); null if not measured. */
  packet_loss_pct: number | null;
  /** Client ISP, if available from the measurement backend; else null. */
  isp: string | null;
  /**
   * Building selection from the CSV-driven catalog. The client submits the
   * building's `code` (the CSV "Property" identifier, e.g. "816"); the server
   * resolves it against the catalog, rejects an unknown code, and denormalizes
   * the building's details onto the persisted row (see the `building_*` fields
   * on {@link TestResultRow}). Building selection is REQUIRED, so this is a
   * non-empty string on a valid submission.
   */
  building: string;
  /**
   * Floor number entered by the user. REQUIRED and validated as a number
   * server-side (integers or a decimal such as a mezzanine like 1.5; a basement
   * may be negative). Stored in the numeric `floor` column.
   */
  floor: number;
  /** Room identifier (<= 100 chars); OPTIONAL — null if not provided. */
  room: string | null;
  /** Support ticket number; null if not provided. */
  ticket_number: string | null;
  /** Raw client log from the engine; null if not provided. */
  client_log: string | null;
  /**
   * Browser-captured telemetry (Req 6.2). The SSID is user-provided in the
   * pre-test form; `os_info`/`network_info` are read from the navigator by the
   * browser. Optional: omitted → coerced to null by `validateSubmission`. These
   * map to the like-named columns, which the agent intake route may overwrite
   * later.
   */
  ssid?: string | null;
  /** Browser-captured network interface info (from navigator); null if absent. */
  network_info?: string | null;
  /** Browser-captured OS info (from navigator); null if absent. */
  os_info?: string | null;
  /**
   * Client public IP as reported by the measurement backend's `getIP.php`
   * (the leading IP token of the engine `clientIp` status field). Browser-
   * supplied; redacted server-side when enabled. Null if unavailable.
   */
  public_ip?: string | null;
  /**
   * Optional user/technician-supplied "Private / LAN IP" from the pre-test
   * form (the browser/server cannot read it). Never gates the test. Capped to
   * VARCHAR(45); redacted server-side when enabled. Null if not provided.
   */
  private_ip?: string | null;
}

/**
 * A fully persisted Test_Result row as stored in the Results_Database.
 * Includes server-derived fields (id, timestamp, ip, ua), authenticated user
 * attributes, and agent-supplied telemetry (filled later, nullable).
 */
export interface TestResultRow extends Omit<ResultsSubmissionBody, 'building' | 'floor'> {
  /** Primary key. */
  id: number;
  /** UTC timestamp with second precision. */
  timestamp: Date;
  /**
   * Stored building name: the resolved building Description (friendly name),
   * written for backward compatibility with the trend aggregation
   * (`GROUP BY building`) and the `idx_test_results_building_ts` index. Null on
   * legacy rows created before a building was captured. NOTE: this differs from
   * the submission body's `building`, which carries the building *code*; the
   * server maps code -> Description before persisting.
   */
  building: string | null;
  /** User-entered floor as a number; null on legacy rows. */
  floor: number | null;
  /** CSV "Property" code the user selected; null on legacy rows. */
  building_code: string | null;
  /** Resolved building Description (friendly name); mirrors `building`. */
  building_description: string | null;
  /** Resolved building street address (CSV "Address 1"); null if unavailable. */
  building_address1: string | null;
  /** Resolved building city; null if unavailable. */
  building_city: string | null;
  /** Resolved building state; null if unavailable. */
  building_state: string | null;
  /** Resolved building zip code (textual); null if unavailable. */
  building_zip: string | null;
  /** Resolved building abbreviation (may be empty); null if unavailable. */
  building_abbreviation: string | null;
  /** Client IP address (redacted when enabled); server-derived. */
  ip: string | null;
  /** User agent; server-derived. */
  ua: string | null;
  /** Authenticated user principal name / email; null when unattributed. */
  user_upn: string | null;
  /** Authenticated user display name; null when unattributed. */
  user_display_name: string | null;
  /** Agent-supplied Wi-Fi SSID; null until agent submits. */
  ssid: string | null;
  /** Agent-supplied network interface info; null until agent submits. */
  network_info: string | null;
  /** Agent-supplied OS info; null until agent submits. */
  os_info: string | null;
  /** Client public IP from `getIP.php` (redacted when enabled); null if absent. */
  public_ip: string | null;
  /** Optional user-provided private/LAN IP (redacted when enabled); null if absent. */
  private_ip: string | null;
  /** IP the server observed at the socket (`request.ip`, redacted when enabled). */
  server_observed_ip: string | null;
}

/**
 * Agent telemetry intake body for `POST /api/agent/telemetry`.
 * Empty strings are accepted for fields the agent could not determine (Req 6.6).
 */
export interface AgentTelemetryBody {
  test_result_id: number;
  ssid: string;
  network_info: string;
  os_info: string;
}

/** Authentication mode for the portal (Req 5.8, 5.9). */
export type AuthMode = 'required' | 'optional';

/** User attributes retrieved from the Auth_Provider (Req 5.3). */
export interface UserAttributes {
  /** User principal name / email. */
  upn: string;
  /** Display name. */
  displayName: string;
}

/** Resolved branding / theme tokens (Req 8). */
export interface ThemeTokens {
  appName: string;
  logoUrl: string;
  colorPrimary: string;
  colorAccent: string;
  surface950: string;
  surfacePanel: string;
  textPrimary: string;
  textSecondary: string;
}

/** A single building's aggregated trend row (Req 4.2). */
export interface TrendRow {
  building: string;
  count: number;
  avg_dl_mbps: number;
  avg_ul_mbps: number;
  avg_ping_ms: number;
  avg_jitter_ms: number;
}

/** Responsive layout selection (Req 10.9, Property 25). */
export type Layout = 'mobile' | 'tablet' | 'desktop';

/**
 * A single building from the CSV-driven catalog (app/public/data/buildings.csv).
 *
 * `code` is the CSV "Property" identifier (a stable numeric string such as
 * "816"); it is what the pre-test form submits and what the server uses to look
 * the building up. The remaining fields are the denormalized detail captured on
 * each Test_Result. `abbreviation` may be empty for some buildings.
 */
export interface Building {
  /** CSV "Property" — the stable identifier the form submits. */
  code: string;
  /** Friendly name shown to the user (CSV "Description"). */
  description: string;
  /** Street address (CSV "Address 1"); empty string when the CSV omits it. */
  address1: string;
  /** City (CSV "City"). */
  city: string;
  /** State (CSV "State"). */
  state: string;
  /** Zip code (CSV "Zip Code"), kept as a string to preserve leading zeros. */
  zip: string;
  /** Short abbreviation (CSV "Abbreviation"); empty string when not assigned. */
  abbreviation: string;
}
