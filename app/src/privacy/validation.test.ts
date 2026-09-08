import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { validateLocationField, validateTicket } from './metrics.js';

/**
 * Property-based tests for the Location and Ticket input validators
 * (Task 4.5, Requirements 2.2, 2.6, 2.7).
 *
 * One property per test, minimum 100 iterations each, tagged with the
 * corresponding correctness property from design.md.
 */

const RUNS = 100;

describe('input validation properties', () => {
  // Feature: txst-speedtest-portal, Property 5: Location length validation is exact
  it('validateLocationField accepts iff s.length <= 100', () => {
    fc.assert(
      fc.property(
        // Generate strings whose length straddles the 100-character boundary
        // (0..200) so both the accepted and rejected sides are exercised.
        fc.string({ minLength: 0, maxLength: 200 }),
        (s) => {
          expect(validateLocationField(s)).toBe(s.length <= 100);
        },
      ),
      { numRuns: RUNS },
    );
  });

  // Feature: txst-speedtest-portal, Property 6: Ticket format validation matches the configured pattern
  it('validateTicket accepts iff t matches the (anchored, g/y-stripped) pattern', () => {
    fc.assert(
      fc.property(
        // A configured ticket-format pattern (as a valid regex source string).
        // Mixing structured patterns with escaped-literal patterns gives a
        // spread of matches and non-matches across the accept/reject boundary.
        // Property 6 concerns matching a configured (valid) pattern, so the
        // generated sources are always valid regular expressions.
        fc.oneof(
          fc.constantFrom(
            'INC[0-9]{7}',
            'TASK-\\d+',
            '[A-Z]{3}-[0-9]{4}',
            '\\d{4,8}',
            'REQ[0-9]+',
            '[a-z]+',
            '.*',
          ),
          // An arbitrary literal string, regex-escaped so it is a valid, exact
          // pattern (matches only itself).
          fc
            .string({ minLength: 1, maxLength: 8 })
            .map((lit) => lit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
        ),
        fc.oneof(
          fc.string({ minLength: 0, maxLength: 20 }),
          fc.stringMatching(/^[A-Z]{0,3}-?[0-9]{0,8}$/),
        ),
        (patternSource, t) => {
          // The reference oracle mirrors validateTicket's contract: anchor the
          // pattern to the whole string, using the same g/y-flag stripping.
          // (These generated patterns carry no flags, so stripping is a no-op.)
          const reference = new RegExp(`^(?:${patternSource})$`);
          const expected = reference.test(t);
          expect(validateTicket(t, patternSource)).toBe(expected);
        },
      ),
      { numRuns: RUNS },
    );
  });
});
