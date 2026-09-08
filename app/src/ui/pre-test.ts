/**
 * Pre-test flow pure logic (Task 14.1).
 *
 * The Live_Test_View's pre-test flow (design.md "Pre-test flow") has three
 * gates that must all pass before a test may start:
 *
 *  1. the data-collection notice has been acknowledged (Req 9.1, 9.2);
 *  2. the Location (building/room) and Ticket_Number inputs are valid
 *     (length + configured pattern) (Req 2.1, 2.2, 2.6, 2.7);
 *  3. the auth affordance is satisfied for the configured mode (Req 5.8) —
 *     modeled by {@link canStartTest} (mode `'optional'` OR authenticated).
 *
 * This module owns the **pure** decision surface for those gates so the whole
 * Start-gating computation is directly unit-testable and shared by the browser
 * bootstrap (`public/app/pre-test.js` re-implements the same rules for the
 * no-bundler static asset) and by later tasks:
 *
 *  - Task 14.2 (Start control) consumes {@link canProceedToStart} to enable /
 *    disable Start.
 *  - Task 14.4 (validation messaging) consumes the field-level validators and
 *    {@link describeStartBlockers} to render inline messages.
 *
 * The validators intentionally mirror the server-side
 * `validateLocationField` / `validateTicket` in `src/privacy/metrics.ts`
 * (same length bound, same anchored-pattern semantics) so client and server
 * agree on what is accepted.
 *
 * Requirements: 2.1, 2.2, 2.6, 2.7, 5.8, 9.1, 9.2
 */

import type { AuthMode } from '../types.js';
import { canStartTest } from '../auth/index.js';
import { validateLocationField, validateTicket } from '../privacy/metrics.js';

/**
 * A single category of data the portal collects, enumerated in the pre-test
 * notice (Req 9.1). `id` is a stable key the browser layer uses for list keys
 * and test hooks; `label`/`description` are the user-facing copy.
 */
export interface DataCategory {
  /** Stable identifier for the category. */
  id: string;
  /** Short user-facing label. */
  label: string;
  /** One-line explanation of what is collected. */
  description: string;
}

/**
 * The exact set of data categories the notice must enumerate (Req 9.1):
 * user identity, client IP address, geographic location, ISP, and operating
 * system / network information. Exported so the browser notice modal and any
 * test that asserts "every category is listed" share one source of truth.
 */
export const DATA_CATEGORIES: readonly DataCategory[] = [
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

/** Maximum accepted length for a Location field (building/room) (Req 2.2). */
export const LOCATION_MAX_LENGTH = 100;

/**
 * The raw, user-entered pre-test form state, plus the resolved auth context.
 *
 * `building`, `room`, and `ticket` are the raw input strings (never trimmed
 * here — the length bound is applied to the value as entered, matching the
 * server validator). `ticketPattern` is the configured Ticket_Number format,
 * supplied by the server (see {@link canProceedToStart} notes). An empty /
 * omitted ticket is treated as "not provided" and does not block Start
 * (Req 2.5); a non-empty ticket must match the pattern (Req 2.7).
 */
export interface PreTestState {
  /** Whether the data-collection notice has been acknowledged (Req 9.2). */
  noticeAcknowledged: boolean;
  /** Building identifier as entered (may be empty). */
  building: string;
  /** Room identifier as entered (may be empty). */
  room: string;
  /** Ticket number as entered (may be empty). */
  ticket: string;
  /**
   * Configured Ticket_Number format. When omitted or empty, no ticket-format
   * constraint is applied (any non-empty ticket is accepted).
   */
  ticketPattern?: string | RegExp | undefined;
  /** Configured authentication mode (Req 5.8, 5.9). */
  authMode: AuthMode;
  /** Whether the current user has an authenticated session. */
  isAuthenticated: boolean;
}

/**
 * Validate a building identifier client-side (Req 2.2, 2.6).
 *
 * Mirrors the server-side {@link validateLocationField}: accepted iff the
 * length is at most {@link LOCATION_MAX_LENGTH}. An empty value is valid
 * (Location is optional — Req 2.5).
 *
 * @param building The building identifier as entered.
 * @returns `true` iff `building.length <= 100`.
 */
export function isBuildingValid(building: string): boolean {
  return validateLocationField(building);
}

/**
 * Validate a room identifier client-side (Req 2.2, 2.6).
 *
 * Mirrors the server-side {@link validateLocationField}: accepted iff the
 * length is at most {@link LOCATION_MAX_LENGTH}. An empty value is valid.
 *
 * @param room The room identifier as entered.
 * @returns `true` iff `room.length <= 100`.
 */
export function isRoomValid(room: string): boolean {
  return validateLocationField(room);
}

/**
 * Validate a Ticket_Number client-side against the configured pattern
 * (Req 2.7).
 *
 * A ticket is optional (Req 2.5): an empty ticket is always valid. When a
 * pattern is configured and the ticket is non-empty, the ticket is accepted
 * iff it matches the pattern using the same anchored, `g`/`y`-stripped
 * semantics as the server-side {@link validateTicket}. When no pattern is
 * configured, any non-empty ticket is accepted (there is nothing to match).
 *
 * @param ticket  The ticket number as entered.
 * @param pattern The configured Ticket_Number format (string or RegExp).
 * @returns `true` iff the ticket is empty, no pattern is configured, or the
 *          ticket matches the configured pattern.
 */
export function isTicketValid(
  ticket: string,
  pattern?: string | RegExp | undefined,
): boolean {
  if (ticket === '') return true;
  if (pattern === undefined || pattern === '') return true;
  return validateTicket(ticket, pattern);
}

/**
 * The distinct reasons Start can be blocked in the pre-test flow. Returned by
 * {@link describeStartBlockers} so Task 14.4 can render an inline message per
 * blocker and Task 14.2 can decide whether Start is enabled.
 */
export type StartBlocker =
  | 'notice-not-acknowledged'
  | 'building-too-long'
  | 'room-too-long'
  | 'ticket-format'
  | 'auth-required';

/**
 * Enumerate every reason Start is currently blocked, in a stable order.
 *
 * An empty array means all gates pass and Start may proceed. The order is
 * deterministic (notice → building → room → ticket → auth) so callers can rely
 * on it for message ordering. This is the field-level companion to
 * {@link canProceedToStart}: the latter is `blockers.length === 0`.
 *
 * @param state The current pre-test state.
 * @returns The list of active {@link StartBlocker}s (empty iff Start is allowed).
 */
export function describeStartBlockers(state: PreTestState): StartBlocker[] {
  const blockers: StartBlocker[] = [];

  if (!state.noticeAcknowledged) {
    blockers.push('notice-not-acknowledged');
  }
  if (!isBuildingValid(state.building)) {
    blockers.push('building-too-long');
  }
  if (!isRoomValid(state.room)) {
    blockers.push('room-too-long');
  }
  if (!isTicketValid(state.ticket, state.ticketPattern)) {
    blockers.push('ticket-format');
  }
  if (!canStartTest(state.authMode, state.isAuthenticated)) {
    blockers.push('auth-required');
  }

  return blockers;
}

/**
 * Decide whether the pre-test flow may proceed to Start.
 *
 * Start is allowed **iff all three gates pass**:
 *  - the data-collection notice is acknowledged (Req 9.2);
 *  - building, room, and ticket are all valid (Req 2.2, 2.6, 2.7);
 *  - the auth affordance is satisfied for the mode via {@link canStartTest}
 *    (Req 5.8) — `'optional'` mode always satisfies it; `'required'` mode
 *    requires an authenticated session.
 *
 * Equivalent to {@link describeStartBlockers}`(state).length === 0`.
 *
 * The `ticketPattern` and `authMode` come from the server (design.md notes the
 * seam: `GET /api/theme` supplies theme tokens today; the auth mode and ticket
 * pattern can be delivered via an injected config endpoint or a `data-*`
 * attribute on the mount — kept out of this pure function so it stays a pure
 * decision over its inputs).
 *
 * @param state The current pre-test state.
 * @returns `true` iff Start may proceed.
 */
export function canProceedToStart(state: PreTestState): boolean {
  return describeStartBlockers(state).length === 0;
}
