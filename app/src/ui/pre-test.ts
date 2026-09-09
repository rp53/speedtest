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
  /**
   * Selected building CODE (the CSV "Property" identifier). Building is
   * REQUIRED and must be chosen from the catalog; an empty value blocks Start.
   */
  building: string;
  /**
   * Floor as entered (the raw string from the number input). REQUIRED and must
   * be a finite number within [{@link FLOOR_MIN}, {@link FLOOR_MAX}].
   */
  floor: string;
  /** Room identifier as entered (OPTIONAL; may be empty). */
  room: string;
  /**
   * Configured Ticket_Number format. Retained for {@link isTicketValid}
   * (ticket is no longer collected in the pre-test UI, so it does not gate
   * Start), but kept so the validator stays available to other callers.
   */
  ticketPattern?: string | RegExp | undefined;
  /** Configured authentication mode (Req 5.8, 5.9). */
  authMode: AuthMode;
  /** Whether the current user has an authenticated session. */
  isAuthenticated: boolean;
}

/**
 * Floor bounds, mirroring the server-side results-route validator. Allows a
 * basement (negative) up through a tall high-rise.
 */
export const FLOOR_MIN = -10;
export const FLOOR_MAX = 200;

/**
 * Whether a building has been selected (Req 2.2). Building is REQUIRED: accepted
 * iff a non-empty building code is present. The server independently verifies
 * the code exists in the catalog.
 *
 * @param building The selected building code.
 * @returns `true` iff a non-empty code was selected.
 */
export function isBuildingSelected(building: string): boolean {
  return typeof building === 'string' && building.trim() !== '';
}

/**
 * Whether the entered floor is a valid number (Req 2.2). Floor is REQUIRED:
 * accepted iff the value is a finite number within [{@link FLOOR_MIN},
 * {@link FLOOR_MAX}]. Mirrors the server-side floor validation.
 *
 * @param floor The floor value as entered (string from the number input).
 * @returns `true` iff `floor` parses to a finite number in range.
 */
export function isFloorValid(floor: string): boolean {
  const s = String(floor ?? '').trim();
  if (s === '') return false;
  const n = Number(s);
  return Number.isFinite(n) && n >= FLOOR_MIN && n <= FLOOR_MAX;
}

/**
 * Validate an optional room identifier client-side (Req 2.6).
 *
 * Room is OPTIONAL: an empty value is valid. When provided it must be at most
 * {@link LOCATION_MAX_LENGTH} characters, mirroring the server-side
 * {@link validateLocationField}.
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
  | 'building-required'
  | 'floor-required'
  | 'room-too-long'
  | 'auth-required';

/**
 * Enumerate every reason Start is currently blocked, in a stable order.
 *
 * An empty array means all gates pass and Start may proceed. The order is
 * deterministic (building → floor → room → auth) so callers can rely
 * on it for message ordering. This is the field-level companion to
 * {@link canProceedToStart}: the latter is `blockers.length === 0`.
 *
 * @param state The current pre-test state.
 * @returns The list of active {@link StartBlocker}s (empty iff Start is allowed).
 */
export function describeStartBlockers(state: PreTestState): StartBlocker[] {
  const blockers: StartBlocker[] = [];

  if (!isBuildingSelected(state.building)) {
    blockers.push('building-required');
  }
  if (!isFloorValid(state.floor)) {
    blockers.push('floor-required');
  }
  if (!isRoomValid(state.room)) {
    blockers.push('room-too-long');
  }
  if (!canStartTest(state.authMode, state.isAuthenticated)) {
    blockers.push('auth-required');
  }

  return blockers;
}

/**
 * Decide whether the pre-test flow may proceed to Start.
 *
 * Start is allowed **iff all gates pass**:
 *  - a building is selected and the floor is a valid number (both REQUIRED),
 *    and the optional room is within length (Req 2.2, 2.6);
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
