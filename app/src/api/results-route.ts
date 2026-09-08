/**
 * `POST /api/results` — the Results Submission API (Task 9.1).
 *
 * Registered as a Fastify plugin. Accepts a client-supplied
 * {@link ResultsSubmissionBody}, validates it server-side, derives the
 * server-only fields (client IP, user agent, authenticated user attributes),
 * applies IP redaction when enabled, persists exactly one row via the injected
 * {@link TestResultsRepository}, and returns `201 { id }` (design.md
 * "2. Results Submission API").
 *
 * Trust boundary (design.md, component 2):
 *  - `ip` is taken from `request.ip` — NEVER from the body.
 *  - `ua` is taken from `request.headers['user-agent']` — NEVER from the body.
 *  - `User_Attributes` (UPN/email + display name) come from the server-side
 *    session resolved via {@link readSession} — NEVER from the body. Any
 *    user-identifying fields present in the body are ignored (Req 3.5, 5.5,
 *    9.6).
 *
 * Server-side validation (Req 2.2, 2.6, 2.7):
 *  - metric fields must be finite numbers; required metrics must be in range;
 *  - building/room must each be at most 100 characters ({@link validateLocationField});
 *  - ticket_number must match the configured pattern ({@link validateTicket})
 *    when a `TICKET_PATTERN` is configured; when unset, any ticket is accepted.
 * A validation failure returns `400 { error, message }` with a clear message
 * and persists nothing.
 *
 * Privacy (Req 9.3): when `REDACT_IP_ADDRESSES=true`, {@link redact} is applied
 * to `ip`, `isp`, `client_log`, and the captured IP fields (`public_ip`,
 * `private_ip`, `server_observed_ip`) before insert so no full or partial
 * client address is stored.
 *
 * Identity (Req 3.5, 5.5, 9.6): when a session exists, `user_upn` /
 * `user_display_name` are persisted from the session; when there is no session
 * (optional-mode unauthenticated), both are stored as null.
 *
 * Injection: the repository and session store are injectable via plugin
 * options so tests can supply fakes. In production `buildApp` passes a repo
 * built from the TLS pool and the shared `app.sessionStore`.
 *
 * Persistence-failure / TLS handling (Task 9.2): when `insertTestResult`
 * rejects, the row is never partially written (the DAL runs BEGIN/INSERT/COMMIT
 * on one connection and rolls back on any error), so the handler logs the
 * failure and returns `503 { error: 'result_not_stored' }` with no `id` (Req
 * 3.6). When the rejection is an encrypted-transmission failure — the TLS
 * handshake or the underlying connection to the Results_Database could not be
 * established — the transmission is aborted (never downgraded to plaintext),
 * the result is retained unsent from the client's perspective (no `id`
 * returned), and a distinct transmission-failed error is logged (Req 9.4).
 * Either way the response is `503` and nothing identifying is echoed from the
 * error into the response or the log message.
 *
 * Requirements: 3.1, 3.2, 3.3, 3.5, 5.5, 9.6, 2.2, 2.6, 2.7, 3.6, 9.4
 */

import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from 'fastify';
import type {
  InsertTestResult,
  TestResultsRepository,
} from '../db/testResults.js';
import type { SessionStore } from '../auth/session-store.js';
import type { ResultsSubmissionBody } from '../types.js';
import { readSession } from '../auth/callback-route.js';
import { redact } from '../privacy/index.js';
import {
  METRIC_SPECS,
  formatMetric,
  validateLocationField,
  validateTicket,
  type MetricKind,
} from '../privacy/metrics.js';

/** Options for the results-route plugin. */
export interface ResultsRouteOptions {
  /**
   * Data access layer used to persist the Test_Result. Injectable so tests can
   * supply a fake; in production `buildApp` builds one from the TLS pool.
   */
  repository: TestResultsRepository;
  /**
   * Server-side session store used to resolve the authenticated user (Req 3.5,
   * 5.5). Defaults to the instance decorated onto the app as `sessionStore`
   * (by the auth callback plugin). Injectable so tests can supply a fake.
   */
  sessionStore?: SessionStore;
  /**
   * The configured Ticket_Number pattern (Req 2.7). When present, a submitted
   * `ticket_number` must match it; when `undefined`/empty, any ticket is
   * accepted. Defaults to reading `TICKET_PATTERN` from the supplied `env`.
   */
  ticketPattern?: string;
  /**
   * Whether IP redaction is enabled (Req 9.3). When `true`, `ip`/`isp`/
   * `client_log` are scrubbed before insert. Defaults to reading
   * `REDACT_IP_ADDRESSES === 'true'` from the supplied `env`.
   */
  redactIp?: boolean;
  /**
   * Environment slice used to derive `ticketPattern`/`redactIp` when those are
   * not passed explicitly. Defaults to `process.env`.
   */
  env?: Record<string, string | undefined>;
}

/** A validation failure: which field and a human-readable reason. */
interface ValidationError {
  error: string;
  message: string;
}

/** The metric fields that are required and range-checked (Req 3.2). */
const REQUIRED_METRICS: ReadonlyArray<
  readonly [keyof ResultsSubmissionBody, MetricKind]
> = [
  ['dl_mbps', 'bandwidth'],
  ['ul_mbps', 'bandwidth'],
  ['ping_ms', 'latency'],
  ['jitter_ms', 'jitter'],
];

/**
 * Optional numeric metric fields that, when provided (non-null), must be finite
 * and within their kind's bounds; when null they persist as null (Req 3.4).
 */
const OPTIONAL_METRICS: ReadonlyArray<
  readonly [keyof ResultsSubmissionBody, MetricKind]
> = [
  ['idle_latency_ms', 'latency'],
  ['loaded_latency_dl_ms', 'latency'],
  ['loaded_latency_ul_ms', 'latency'],
  ['packet_loss_pct', 'loss'],
];

/** Return `true` iff `v` is a finite number within `[min, max]`. */
function inRange(v: unknown, kind: MetricKind): v is number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return false;
  const spec = METRIC_SPECS[kind];
  return v >= spec.min && v <= spec.max;
}

/** Coerce a possibly-null optional string, trimming to null when empty. */
function optionalString(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') return null;
  return v;
}

/** Cap a nullable string to `max` characters (for fixed-width DB columns). */
function capLength(v: string | null, max: number): string | null {
  if (v === null) return null;
  return v.length > max ? v.slice(0, max) : v;
}

/**
 * Validate the client-supplied body server-side and, on success, return a
 * normalized {@link ResultsSubmissionBody}. On failure return a
 * {@link ValidationError} describing the first problem found.
 *
 * Only the metric ranges, Location lengths, and ticket pattern are enforced
 * here (Req 2.2, 2.6, 2.7, 3.2). Server-only fields (ip/ua/user) are not part
 * of the body and are added by the caller.
 */
export function validateSubmission(
  body: unknown,
  ticketPattern: string | undefined,
): { ok: true; value: ResultsSubmissionBody } | { ok: false; error: ValidationError } {
  if (typeof body !== 'object' || body === null) {
    return {
      ok: false,
      error: { error: 'invalid_body', message: 'Request body must be a JSON object.' },
    };
  }
  const b = body as Record<string, unknown>;

  // Required metrics: finite and in range (Req 3.2).
  for (const [field, kind] of REQUIRED_METRICS) {
    if (!inRange(b[field], kind)) {
      const spec = METRIC_SPECS[kind];
      return {
        ok: false,
        error: {
          error: 'invalid_metric',
          message: `Field '${String(field)}' must be a number between ${spec.min} and ${spec.max}.`,
        },
      };
    }
  }

  // Optional metrics: when present (non-null) must be finite and in range;
  // null is allowed and persists as null (Req 3.4).
  for (const [field, kind] of OPTIONAL_METRICS) {
    const v = b[field];
    if (v !== undefined && v !== null && !inRange(v, kind)) {
      const spec = METRIC_SPECS[kind];
      return {
        ok: false,
        error: {
          error: 'invalid_metric',
          message: `Field '${String(field)}' must be null or a number between ${spec.min} and ${spec.max}.`,
        },
      };
    }
  }

  // Location length validation (Req 2.2, 2.6) — building and room each <= 100.
  const building = optionalString(b.building);
  if (building !== null && !validateLocationField(building)) {
    return {
      ok: false,
      error: {
        error: 'invalid_location',
        message: 'Building must be at most 100 characters.',
      },
    };
  }
  const room = optionalString(b.room);
  if (room !== null && !validateLocationField(room)) {
    return {
      ok: false,
      error: {
        error: 'invalid_location',
        message: 'Room must be at most 100 characters.',
      },
    };
  }

  // Ticket pattern validation (Req 2.7) — only when a pattern is configured and
  // a non-empty ticket is supplied. When no pattern is configured, accept any.
  const ticket = optionalString(b.ticket_number);
  if (
    ticket !== null &&
    ticket !== '' &&
    ticketPattern !== undefined &&
    ticketPattern.trim() !== '' &&
    !validateTicket(ticket, ticketPattern)
  ) {
    return {
      ok: false,
      error: {
        error: 'invalid_ticket',
        message: 'Ticket number does not match the configured format.',
      },
    };
  }

  return {
    ok: true,
    value: {
      dl_mbps: formatMetric(b.dl_mbps as number, 'bandwidth'),
      ul_mbps: formatMetric(b.ul_mbps as number, 'bandwidth'),
      ping_ms: formatMetric(b.ping_ms as number, 'latency'),
      jitter_ms: formatMetric(b.jitter_ms as number, 'jitter'),
      idle_latency_ms:
        b.idle_latency_ms == null ? null : formatMetric(b.idle_latency_ms as number, 'latency'),
      loaded_latency_dl_ms:
        b.loaded_latency_dl_ms == null
          ? null
          : formatMetric(b.loaded_latency_dl_ms as number, 'latency'),
      loaded_latency_ul_ms:
        b.loaded_latency_ul_ms == null
          ? null
          : formatMetric(b.loaded_latency_ul_ms as number, 'latency'),
      packet_loss_pct:
        b.packet_loss_pct == null ? null : formatMetric(b.packet_loss_pct as number, 'loss'),
      isp: optionalString(b.isp),
      building,
      room,
      ticket_number: ticket,
      client_log: optionalString(b.client_log),
      // Browser-captured telemetry (Req 6.2). SSID is user-provided; os_info/
      // network_info come from the navigator. SSID is capped to VARCHAR(255);
      // network_info/os_info are TEXT columns so need no length cap. Missing
      // values coerce to null via optionalString.
      ssid: capLength(optionalString(b.ssid), 255),
      network_info: optionalString(b.network_info),
      os_info: optionalString(b.os_info),
      // Browser-supplied IP capture (Req 9.3): `public_ip` is the leading IP
      // token from the measurement backend's getIP.php; `private_ip` is an
      // optional user-entered LAN IP capped to VARCHAR(45). `server_observed_ip`
      // is NOT trusted from the body — the handler derives it from request.ip.
      public_ip: optionalString(b.public_ip),
      private_ip: capLength(optionalString(b.private_ip), 45),
    },
  };
}

/**
 * Node/`pg` error codes that indicate the encrypted connection to the
 * Results_Database could not be established — either the TLS handshake failed
 * (certificate/negotiation errors) or the underlying socket could never connect
 * (DNS/refused/unreachable/timeout). These are treated as
 * encrypted-transmission failures (Req 9.4): the transmission is aborted and
 * the result is retained unsent. `ETIMEDOUT`/`ECONNRESET` are included because
 * `pg`'s `connectionTimeoutMillis` and a dropped handshake surface as those.
 */
const TLS_OR_CONNECTION_ERROR_CODES: ReadonlySet<string> = new Set([
  // Socket-level connection establishment failures.
  'ECONNREFUSED',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ETIMEDOUT',
  'ECONNRESET',
  'EAI_AGAIN',
  'EPIPE',
  // TLS handshake / certificate verification failures (Node TLS + OpenSSL).
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_SSL_WRONG_VERSION_NUMBER',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'CERT_HAS_EXPIRED',
]);

/**
 * Substrings that mark an encrypted-transmission failure when a numeric/string
 * error `code` is not present. `pg` reports a server that refuses TLS with a
 * message like "The server does not support SSL connections"; Node surfaces
 * many TLS handshake failures with messages containing "SSL"/"TLS"/
 * "certificate". Matching is case-insensitive and only used as a fallback.
 */
const TLS_MESSAGE_MARKERS: readonly string[] = [
  'does not support ssl',
  'ssl connection',
  'ssl routines',
  'tls',
  'certificate',
  'handshake',
];

/**
 * Classify a rejection from {@link TestResultsRepository.insertTestResult} as an
 * encrypted-transmission (TLS/connection-establishment) failure or a generic
 * persistence failure.
 *
 * Returns `true` when the error looks like the encrypted connection to the
 * Results_Database could not be established (Req 9.4): a known socket/TLS error
 * `code`, or — as a fallback when no code is present — a TLS-related message
 * marker. Everything else (constraint violations, query errors, unexpected
 * failures) is treated as a generic persistence failure (Req 3.6).
 */
export function isTransmissionFailure(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;

  const code = (error as { code?: unknown }).code;
  if (typeof code === 'string' && TLS_OR_CONNECTION_ERROR_CODES.has(code)) {
    return true;
  }

  const message = (error as { message?: unknown }).message;
  if (typeof message === 'string') {
    const lower = message.toLowerCase();
    return TLS_MESSAGE_MARKERS.some((marker) => lower.includes(marker));
  }

  return false;
}

/** Extract the server-side user agent from the request (Req 3.2). */
function serverUserAgent(request: FastifyRequest): string | null {
  const ua = request.headers['user-agent'];
  if (typeof ua === 'string' && ua !== '') return ua;
  return null;
}

/**
 * Fastify plugin registering `POST /api/results`.
 *
 * Builds the insert row from the validated body plus server-derived fields and
 * inserts one row via the injected repository, returning `201 { id }`.
 */
export const resultsRoutePlugin: FastifyPluginAsync<ResultsRouteOptions> = async (
  app: FastifyInstance,
  opts: ResultsRouteOptions,
) => {
  const { repository } = opts;
  const env = opts.env ?? {};
  const sessionStore: SessionStore | undefined =
    opts.sessionStore ??
    (app.hasDecorator('sessionStore') ? app.sessionStore : undefined);
  const ticketPattern = opts.ticketPattern ?? env.TICKET_PATTERN;
  const redactIp =
    opts.redactIp ?? (env.REDACT_IP_ADDRESSES ?? '').trim().toLowerCase() === 'true';

  app.post('/api/results', async (request, reply) => {
    // 1. Validate the client-supplied body server-side (Req 2.2, 2.6, 2.7, 3.2).
    const validated = validateSubmission(request.body, ticketPattern);
    if (!validated.ok) {
      return reply.code(400).send(validated.error);
    }
    const submission = validated.value;

    // 2. Derive server-only fields. ip/ua come from the request, NEVER the body
    //    (design.md, component 2). User attributes come from the session,
    //    NEVER the body (Req 3.5, 5.5, 9.6).
    let ip: string | null = request.ip ?? null;
    let isp = submission.isp;
    let clientLog = submission.client_log;
    const ua = serverUserAgent(request);
    // server_observed_ip mirrors the server-derived `ip` (request.ip), NEVER a
    // body-supplied value. public_ip/private_ip are browser-supplied.
    let serverObservedIp: string | null = request.ip ?? null;
    let publicIp: string | null = submission.public_ip ?? null;
    let privateIp: string | null = submission.private_ip ?? null;

    // 3. Apply IP redaction to every stored IP field when enabled (Req 9.3):
    //    ip/isp/client_log plus the new public_ip/private_ip/server_observed_ip.
    if (redactIp) {
      if (ip !== null) ip = redact(ip);
      if (isp !== null) isp = redact(isp);
      if (clientLog !== null) clientLog = redact(clientLog);
      if (publicIp !== null) publicIp = redact(publicIp);
      if (privateIp !== null) privateIp = redact(privateIp);
      if (serverObservedIp !== null) serverObservedIp = redact(serverObservedIp);
    }

    // 4. Resolve authenticated user attributes from the session (null when
    //    unauthenticated — optional mode) (Req 3.5, 5.5, 9.6).
    const session =
      sessionStore !== undefined ? readSession(request, sessionStore) : undefined;
    const userUpn = session?.user.upn ?? null;
    const userDisplayName = session?.user.displayName ?? null;

    // 5. Build the insert row. Browser-captured telemetry (ssid/network_info/
    //    os_info) is now persisted at submission from the validated body; the
    //    agent intake route may still overwrite these later.
    const row: InsertTestResult = {
      dl_mbps: submission.dl_mbps,
      ul_mbps: submission.ul_mbps,
      ping_ms: submission.ping_ms,
      jitter_ms: submission.jitter_ms,
      idle_latency_ms: submission.idle_latency_ms,
      loaded_latency_dl_ms: submission.loaded_latency_dl_ms,
      loaded_latency_ul_ms: submission.loaded_latency_ul_ms,
      packet_loss_pct: submission.packet_loss_pct,
      isp,
      building: submission.building,
      room: submission.room,
      ticket_number: submission.ticket_number,
      client_log: clientLog,
      ip,
      ua,
      user_upn: userUpn,
      user_display_name: userDisplayName,
      ssid: submission.ssid ?? null,
      network_info: submission.network_info ?? null,
      os_info: submission.os_info ?? null,
      public_ip: publicIp,
      private_ip: privateIp,
      server_observed_ip: serverObservedIp,
    };

    // 6. Persist one row in a single transaction and return the new id.
    //    The DAL runs BEGIN/INSERT/COMMIT on one connection and rolls back on
    //    any error, so a rejection here means NO partial row was written.
    try {
      const id = await repository.insertTestResult(row);
      return reply.code(201).send({ id });
    } catch (error) {
      // Persistence failed (Req 3.6, 9.4). No partial write occurred (the DAL
      // transaction rolled back), so no `id` is produced and nothing is
      // returned that would imply the result was stored. We distinguish an
      // encrypted-transmission failure (TLS/connection could not be
      // established) from a generic DB failure for logging, but both abort the
      // write and return 503 result_not_stored — the result is retained unsent
      // from the client's perspective. We log the error object itself for
      // diagnostics but keep the response body free of any error detail so no
      // secrets or internals leak to the client.
      if (isTransmissionFailure(error)) {
        // Req 9.4: encrypted connection could not be established — abort the
        // transmission, retain the result unsent, log a transmission-failed
        // error (never fall back to plaintext).
        app.log.error(
          { err: error },
          'result_transmission_failed: encrypted connection to Results_Database could not be established; result retained unsent',
        );
      } else {
        // Req 3.6: generic persistence failure — no partial write; log it.
        app.log.error(
          { err: error },
          'result_not_stored: failed to persist Test_Result to Results_Database',
        );
      }
      return reply.code(503).send({ error: 'result_not_stored' });
    }
  });
};

export default resultsRoutePlugin;
