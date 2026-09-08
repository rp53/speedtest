import { describe, it } from 'vitest';
import fc from 'fast-check';
import { phaseForState, type Phase } from './index';
import type { EngineTestState } from '../types';

/**
 * Property-based test for the engine-state to stepper-phase mapping (Task 13.4).
 *
 * Requirement 10.4: the stepper surfaces exactly four phases in order
 * (idle baseline -> download -> upload -> completion). `phaseForState`
 * collapses the finer-grained `EngineTestState` onto these four phases, and
 * must be total (defined for every state) and single-valued (returns exactly
 * one valid `Phase`).
 */
describe('phaseForState', () => {
  // The four valid stepper phases (single-valued codomain).
  const VALID_PHASES: readonly Phase[] = [
    'idle-baseline',
    'download',
    'upload',
    'completion',
  ];

  // Every possible EngineTestState value.
  const ALL_STATES: readonly EngineTestState[] = [-1, 0, 1, 2, 3, 4, 5];

  /**
   * Independent oracle for the expected phase of each engine state, encoding
   * the engine's meaning per design.md / Req 10.4 rather than mirroring the
   * implementation's control flow:
   *   0,1,3 -> idle-baseline   2 -> download   4 -> upload   5,-1 -> completion
   */
  const expectedPhase = (state: EngineTestState): Phase => {
    switch (state) {
      case 0: // not started
      case 1: // starting
      case 3: // ping/jitter (idle/unloaded latency measurement)
        return 'idle-baseline';
      case 2: // download load phase
        return 'download';
      case 4: // upload load phase
        return 'upload';
      case 5: // finished
      case -1: // aborted (terminal)
        return 'completion';
    }
  };

  // Feature: txst-speedtest-portal, Property 24: Phase mapping is single-valued and correct
  it('maps every engine state to exactly one of the four valid phases, matching the oracle', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<EngineTestState>(...ALL_STATES),
        (state) => {
          const phase = phaseForState(state);

          // Single-valued / total: the returned value is always one of the
          // four valid Phase strings.
          if (!VALID_PHASES.includes(phase)) {
            return false;
          }

          // Correct: matches the independent oracle for this state.
          return phase === expectedPhase(state);
        },
      ),
      { numRuns: 100 },
    );
  });
});
