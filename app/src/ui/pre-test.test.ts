import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { AuthMode } from '../types.js';
import {
  DATA_CATEGORIES,
  LOCATION_MAX_LENGTH,
  isBuildingValid,
  isRoomValid,
  isTicketValid,
  describeStartBlockers,
  canProceedToStart,
  type PreTestState,
} from './pre-test.js';

/**
 * Unit + property tests for the pre-test flow pure logic (Task 14.1).
 *
 * Requirements 2.1, 2.2, 2.6, 2.7, 5.8, 9.1, 9.2. These cover the field-level
 * validators (mirroring the server-side validators) and the composite
 * Start-gating decision (`canProceedToStart` / `describeStartBlockers`).
 */

const RUNS = 100;

/** A pre-test state with every gate satisfied, for targeted mutation in tests. */
function passingState(overrides: Partial<PreTestState> = {}): PreTestState {
  return {
    noticeAcknowledged: true,
    building: 'Undergraduate Academic Center',
    room: '101',
    ticket: 'INC1234567',
    ticketPattern: 'INC[0-9]{7}',
    authMode: 'optional',
    isAuthenticated: false,
    ...overrides,
  };
}

describe('DATA_CATEGORIES (Req 9.1)', () => {
  it('enumerates each required data category', () => {
    const ids = DATA_CATEGORIES.map((c) => c.id);
    expect(ids).toEqual([
      'identity',
      'client-ip',
      'geo-location',
      'isp',
      'os-network',
    ]);
  });

  it('gives every category a non-empty label and description', () => {
    for (const category of DATA_CATEGORIES) {
      expect(category.label.length).toBeGreaterThan(0);
      expect(category.description.length).toBeGreaterThan(0);
    }
  });
});

describe('location validators (Req 2.2, 2.6)', () => {
  it('isBuildingValid/isRoomValid accept empty and boundary-length values', () => {
    expect(isBuildingValid('')).toBe(true);
    expect(isRoomValid('')).toBe(true);
    expect(isBuildingValid('a'.repeat(LOCATION_MAX_LENGTH))).toBe(true);
    expect(isRoomValid('a'.repeat(LOCATION_MAX_LENGTH))).toBe(true);
  });

  it('isBuildingValid/isRoomValid reject values over the length bound', () => {
    const tooLong = 'a'.repeat(LOCATION_MAX_LENGTH + 1);
    expect(isBuildingValid(tooLong)).toBe(false);
    expect(isRoomValid(tooLong)).toBe(false);
  });

  // Mirrors server-side Property 5 so the client agrees on the exact bound.
  it('accepts iff length <= 100 (property)', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 0, maxLength: 200 }), (s) => {
        const expected = s.length <= LOCATION_MAX_LENGTH;
        expect(isBuildingValid(s)).toBe(expected);
        expect(isRoomValid(s)).toBe(expected);
      }),
      { numRuns: RUNS },
    );
  });
});

describe('isTicketValid (Req 2.5, 2.7)', () => {
  it('treats an empty ticket as valid regardless of pattern (optional field)', () => {
    expect(isTicketValid('', 'INC[0-9]{7}')).toBe(true);
    expect(isTicketValid('', undefined)).toBe(true);
  });

  it('accepts any non-empty ticket when no pattern is configured', () => {
    expect(isTicketValid('anything-goes', undefined)).toBe(true);
    expect(isTicketValid('anything-goes', '')).toBe(true);
  });

  it('matches the configured pattern anchored to the whole string', () => {
    expect(isTicketValid('INC1234567', 'INC[0-9]{7}')).toBe(true);
    expect(isTicketValid('INC12345', 'INC[0-9]{7}')).toBe(false);
    expect(isTicketValid('xINC1234567', 'INC[0-9]{7}')).toBe(false);
  });
});

describe('describeStartBlockers / canProceedToStart', () => {
  it('reports no blockers when every gate passes', () => {
    const state = passingState();
    expect(describeStartBlockers(state)).toEqual([]);
    expect(canProceedToStart(state)).toBe(true);
  });

  it('blocks when the data notice is not acknowledged (Req 9.2)', () => {
    const state = passingState({ noticeAcknowledged: false });
    expect(describeStartBlockers(state)).toContain('notice-not-acknowledged');
    expect(canProceedToStart(state)).toBe(false);
  });

  it('blocks when building exceeds the length bound (Req 2.6)', () => {
    const state = passingState({ building: 'a'.repeat(LOCATION_MAX_LENGTH + 1) });
    expect(describeStartBlockers(state)).toContain('building-too-long');
    expect(canProceedToStart(state)).toBe(false);
  });

  it('blocks when room exceeds the length bound (Req 2.6)', () => {
    const state = passingState({ room: 'a'.repeat(LOCATION_MAX_LENGTH + 1) });
    expect(describeStartBlockers(state)).toContain('room-too-long');
    expect(canProceedToStart(state)).toBe(false);
  });

  it('blocks when a non-empty ticket does not match the pattern (Req 2.7)', () => {
    const state = passingState({ ticket: 'NOPE' });
    expect(describeStartBlockers(state)).toContain('ticket-format');
    expect(canProceedToStart(state)).toBe(false);
  });

  it('blocks required-mode start for an unauthenticated user (Req 5.8)', () => {
    const state = passingState({ authMode: 'required', isAuthenticated: false });
    expect(describeStartBlockers(state)).toContain('auth-required');
    expect(canProceedToStart(state)).toBe(false);
  });

  it('allows required-mode start once authenticated (Req 5.8)', () => {
    const state = passingState({ authMode: 'required', isAuthenticated: true });
    expect(canProceedToStart(state)).toBe(true);
  });

  it('reports blockers in the stable notice -> building -> room -> ticket -> auth order', () => {
    const state = passingState({
      noticeAcknowledged: false,
      building: 'a'.repeat(LOCATION_MAX_LENGTH + 1),
      room: 'a'.repeat(LOCATION_MAX_LENGTH + 1),
      ticket: 'NOPE',
      authMode: 'required',
      isAuthenticated: false,
    });
    expect(describeStartBlockers(state)).toEqual([
      'notice-not-acknowledged',
      'building-too-long',
      'room-too-long',
      'ticket-format',
      'auth-required',
    ]);
  });

  // canProceedToStart is exactly "no blockers", across arbitrary states.
  it('canProceedToStart(state) === (describeStartBlockers(state).length === 0) (property)', () => {
    const modeArb: fc.Arbitrary<AuthMode> = fc.constantFrom('required', 'optional');
    const stateArb: fc.Arbitrary<PreTestState> = fc.record({
      noticeAcknowledged: fc.boolean(),
      building: fc.string({ minLength: 0, maxLength: 150 }),
      room: fc.string({ minLength: 0, maxLength: 150 }),
      ticket: fc.oneof(
        fc.constant(''),
        fc.stringMatching(/^INC[0-9]{7}$/),
        fc.string({ minLength: 1, maxLength: 12 }),
      ),
      ticketPattern: fc.constant('INC[0-9]{7}'),
      authMode: modeArb,
      isAuthenticated: fc.boolean(),
    });

    fc.assert(
      fc.property(stateArb, (state) => {
        expect(canProceedToStart(state)).toBe(
          describeStartBlockers(state).length === 0,
        );
      }),
      { numRuns: RUNS },
    );
  });
});
