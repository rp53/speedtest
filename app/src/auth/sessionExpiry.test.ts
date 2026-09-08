import { describe, it } from 'vitest';
import fc from 'fast-check';
import { isSessionExpired, SESSION_IDLE_TIMEOUT_MS } from './index';

/**
 * Property-based test for session idle expiry (Task 7.3).
 *
 * Requirement 5.7: an authenticated session is expired iff the elapsed idle
 * time is at least the 30-minute threshold, i.e.
 * `now - lastActivity >= SESSION_IDLE_TIMEOUT_MS`. The boundary is inclusive:
 * at exactly 30 minutes the session is expired.
 *
 * The generator deliberately straddles the 30-minute boundary — it picks a
 * `lastActivity` and an elapsed offset drawn from a window centred on the
 * threshold (including exactly at, just below, and just above the boundary) —
 * so the inclusive edge is exercised on nearly every run, alongside a wide
 * range of far-from-boundary values.
 */
describe('isSessionExpired', () => {
  // Feature: txst-speedtest-portal, Property 17: Session expiry after idle threshold
  it('returns true iff now - lastActivity >= SESSION_IDLE_TIMEOUT_MS', () => {
    fc.assert(
      fc.property(
        // A plausible epoch-ms base for lastActivity.
        fc.integer({ min: 0, max: 4_102_444_800_000 }),
        // Elapsed offset relative to the exact threshold. Values near 0 land
        // right on / adjacent to the 30-min boundary; the wider range covers
        // clearly-expired and clearly-active sessions.
        fc.integer({ min: -SESSION_IDLE_TIMEOUT_MS, max: SESSION_IDLE_TIMEOUT_MS }),
        (lastActivity, delta) => {
          const now = lastActivity + SESSION_IDLE_TIMEOUT_MS + delta;
          const elapsed = now - lastActivity;
          const expected = elapsed >= SESSION_IDLE_TIMEOUT_MS;
          return isSessionExpired(lastActivity, now) === expected;
        },
      ),
      { numRuns: 100 },
    );
  });
});
