import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { canStartTest } from './index.js';
import type { AuthMode } from '../types.js';

/**
 * Property-based test for test-start gating (Task 7.2).
 *
 * Requirements 5.8, 5.9: a test may start iff the auth mode is `'optional'` OR
 * the user is authenticated. In `'required'` mode an unauthenticated user is
 * blocked; in `'optional'` mode the test is always allowed.
 */
describe('canStartTest', () => {
  // Feature: txst-speedtest-portal, Property 16: Test-start gating follows auth mode
  it('returns true iff mode === "optional" OR isAuthenticated', () => {
    const modeArb: fc.Arbitrary<AuthMode> = fc.constantFrom(
      'required',
      'optional',
    );

    fc.assert(
      fc.property(modeArb, fc.boolean(), (mode, isAuthenticated) => {
        const expected = mode === 'optional' || isAuthenticated;
        expect(canStartTest(mode, isAuthenticated)).toBe(expected);
      }),
      { numRuns: 100 },
    );
  });
});
