import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { AuthMode } from '../types.js';
import {
  DATA_CATEGORIES,
  LOCATION_MAX_LENGTH,
  FLOOR_MIN,
  FLOOR_MAX,
  isBuildingSelected,
  isFloorValid,
  isRoomValid,
  isTicketValid,
  describeStartBlockers,
  canProceedToStart,
  type PreTestState,
} from './pre-test.js';

/**
 * Unit + property tests for the pre-test flow pure logic (Task 14.1).
 *
 * Requirements 2.1, 2.2, 2.6, 5.8, 9.1, 9.2. Building is REQUIRED (chosen from
 * the catalog), Floor is REQUIRED (numeric), Room is OPTIONAL (length-capped).
 * These cover the field-level validators and the composite Start-gating
 * decision (`canProceedToStart` / `describeStartBlockers`).
 */

const RUNS = 100;

/** A pre-test state with every gate satisfied, for targeted mutation in tests. */
function passingState(overrides: Partial<PreTestState> = {}): PreTestState {
  return {
    building: '816',
    floor: '3',
    room: '101',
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

describe('building selection (Req 2.2)', () => {
  it('isBuildingSelected requires a non-empty code', () => {
    expect(isBuildingSelected('816')).toBe(true);
    expect(isBuildingSelected('')).toBe(false);
    expect(isBuildingSelected('   ')).toBe(false);
  });
});

describe('floor validator (Req 2.2)', () => {
  it('accepts finite numbers within [FLOOR_MIN, FLOOR_MAX]', () => {
    expect(isFloorValid('0')).toBe(true);
    expect(isFloorValid('3')).toBe(true);
    expect(isFloorValid(String(FLOOR_MIN))).toBe(true);
    expect(isFloorValid(String(FLOOR_MAX))).toBe(true);
    expect(isFloorValid('-1')).toBe(true); // basement
  });

  it('rejects empty, non-numeric, or out-of-range values', () => {
    expect(isFloorValid('')).toBe(false);
    expect(isFloorValid('   ')).toBe(false);
    expect(isFloorValid('ground')).toBe(false);
    expect(isFloorValid(String(FLOOR_MIN - 1))).toBe(false);
    expect(isFloorValid(String(FLOOR_MAX + 1))).toBe(false);
  });
});

describe('room validator (Req 2.6) — optional, length-capped', () => {
  it('accepts empty and boundary-length values', () => {
    expect(isRoomValid('')).toBe(true);
    expect(isRoomValid('a'.repeat(LOCATION_MAX_LENGTH))).toBe(true);
  });

  it('rejects values over the length bound', () => {
    expect(isRoomValid('a'.repeat(LOCATION_MAX_LENGTH + 1))).toBe(false);
  });

  it('accepts iff length <= 100 (property)', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 0, maxLength: 200 }), (s) => {
        expect(isRoomValid(s)).toBe(s.length <= LOCATION_MAX_LENGTH);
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

  it('blocks when no building is selected (Req 2.2)', () => {
    const state = passingState({ building: '' });
    expect(describeStartBlockers(state)).toContain('building-required');
    expect(canProceedToStart(state)).toBe(false);
  });

  it('blocks when floor is missing or not a number (Req 2.2)', () => {
    expect(describeStartBlockers(passingState({ floor: '' }))).toContain(
      'floor-required',
    );
    expect(describeStartBlockers(passingState({ floor: 'ground' }))).toContain(
      'floor-required',
    );
  });

  it('blocks when the optional room exceeds the length bound (Req 2.6)', () => {
    const state = passingState({ room: 'a'.repeat(LOCATION_MAX_LENGTH + 1) });
    expect(describeStartBlockers(state)).toContain('room-too-long');
    expect(canProceedToStart(state)).toBe(false);
  });

  it('allows an empty (omitted) optional room', () => {
    const state = passingState({ room: '' });
    expect(describeStartBlockers(state)).toEqual([]);
    expect(canProceedToStart(state)).toBe(true);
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

  it('reports blockers in the stable building -> floor -> room -> auth order', () => {
    const state = passingState({
      building: '',
      floor: '',
      room: 'a'.repeat(LOCATION_MAX_LENGTH + 1),
      authMode: 'required',
      isAuthenticated: false,
    });
    expect(describeStartBlockers(state)).toEqual([
      'building-required',
      'floor-required',
      'room-too-long',
      'auth-required',
    ]);
  });

  // canProceedToStart is exactly "no blockers", across arbitrary states.
  it('canProceedToStart(state) === (describeStartBlockers(state).length === 0) (property)', () => {
    const modeArb: fc.Arbitrary<AuthMode> = fc.constantFrom('required', 'optional');
    const stateArb: fc.Arbitrary<PreTestState> = fc.record({
      building: fc.oneof(fc.constant(''), fc.string({ minLength: 1, maxLength: 8 })),
      floor: fc.oneof(
        fc.constant(''),
        fc.constant('ground'),
        fc.integer({ min: -20, max: 220 }).map(String),
      ),
      room: fc.string({ minLength: 0, maxLength: 150 }),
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
