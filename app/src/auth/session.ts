/**
 * Session and auth-mode pure logic (Task 7.1).
 *
 * Two pure decision functions used by the auth/session layer (Task 8) and the
 * pre-test UI gating (Task 14):
 *
 *  - `isSessionExpired(lastActivity, now)` — idle-timeout policy (Req 5.7).
 *  - `canStartTest(mode, isAuthenticated)` — test-start gating (Req 5.8, 5.9).
 *
 * Both are pure: they read only their arguments, never touch wall-clock time,
 * I/O, or shared state, and always return the same output for the same input.
 * This keeps them directly unit- and property-testable (Properties 16, 17).
 *
 * See design.md:
 *  - "4. Entra OAuth / OIDC flow" — Idle expiry (Req 5.7); Modes (Req 5.8, 5.9)
 *  - Property 16 — Test-start gating follows auth mode
 *  - Property 17 — Session expiry after idle threshold
 *
 * Requirements: 5.7, 5.8, 5.9
 */

import type { AuthMode } from '../types.js';

/**
 * The idle-session timeout: 30 minutes, expressed in milliseconds.
 *
 * Time is represented throughout this module as **epoch milliseconds**
 * (`number`), matching `Date.now()`. Milliseconds are chosen over `Date`
 * objects so the comparison is plain, side-effect-free integer arithmetic with
 * no timezone or mutation concerns.
 */
export const SESSION_IDLE_TIMEOUT_MS = 30 * 60 * 1000;

/**
 * Decide whether an authenticated session has expired due to inactivity.
 *
 * A session is expired **iff** the elapsed time since its last activity is at
 * least the 30-minute idle threshold, i.e. `now - lastActivity >= 30 minutes`
 * (Req 5.7, Property 17). The boundary is inclusive: at exactly 30 minutes of
 * inactivity the session is considered expired.
 *
 * Pure function. Both timestamps are **epoch milliseconds** (as from
 * `Date.now()`); the caller is responsible for supplying a consistent clock.
 *
 * @param lastActivity Epoch ms of the session's most recent activity.
 * @param now          Epoch ms of the current instant.
 * @returns `true` iff `now - lastActivity >= SESSION_IDLE_TIMEOUT_MS`.
 */
export function isSessionExpired(lastActivity: number, now: number): boolean {
  return now - lastActivity >= SESSION_IDLE_TIMEOUT_MS;
}

/**
 * Decide whether a test may be started given the auth mode and auth state.
 *
 * Gating rule (Req 5.8, 5.9, Property 16): a test may start **iff** the mode is
 * `'optional'` OR the user is authenticated. In `'required'` mode an
 * unauthenticated user is blocked; in `'optional'` mode the test is always
 * allowed (and, when unauthenticated, recorded as unattributed — Req 5.9).
 *
 * This function models the auth dimension of the gate only. The orthogonal
 * data-notice acknowledgement gate (Req 9.2) is enforced separately by the UI
 * pre-test flow (Task 14.1); this function assumes the notice has been
 * acknowledged, consistent with Property 16.
 *
 * Pure function.
 *
 * @param mode            The configured authentication mode.
 * @param isAuthenticated Whether the current user has an authenticated session.
 * @returns `true` iff `mode === 'optional' || isAuthenticated`.
 */
export function canStartTest(mode: AuthMode, isAuthenticated: boolean): boolean {
  return mode === 'optional' || isAuthenticated;
}
