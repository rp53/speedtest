/**
 * Unit tests for the Live_Test_View pure logic (Task 14.2).
 *
 * Covers the stepper active-step mapping (Req 10.4), the technical-panel
 * projection incl. the loaded-latency average (Req 10.3), and the invariants
 * that keep the browser bootstrap and the typed surface in agreement.
 */
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { EngineTestState } from '../types.js';
import {
  STEPPER_PHASES,
  STEPPER_LABELS,
  activeStepFromState,
  technicalMeasurements,
  loadedLatencyAvg,
} from './live-view.js';
import { phaseForState } from '../engine/index.js';

const ALL_STATES: EngineTestState[] = [-1, 0, 1, 2, 3, 4, 5];

describe('STEPPER_PHASES', () => {
  it('lists the four phases in display order', () => {
    expect(STEPPER_PHASES).toEqual([
      'idle-baseline',
      'download',
      'upload',
      'completion',
    ]);
  });

  it('has a label for every phase', () => {
    for (const phase of STEPPER_PHASES) {
      expect(STEPPER_LABELS[phase]).toBeTruthy();
    }
  });
});

describe('activeStepFromState', () => {
  it('returns the index of phaseForState within STEPPER_PHASES for every state', () => {
    for (const state of ALL_STATES) {
      const idx = activeStepFromState(state);
      expect(idx).toBe(STEPPER_PHASES.indexOf(phaseForState(state)));
      // Always a real, single index into the stepper (never -1).
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(idx).toBeLessThan(STEPPER_PHASES.length);
    }
  });

  it('maps the load phases to the download/upload steps', () => {
    expect(activeStepFromState(2)).toBe(STEPPER_PHASES.indexOf('download'));
    expect(activeStepFromState(4)).toBe(STEPPER_PHASES.indexOf('upload'));
  });

  it('maps starting/ping states to the idle-baseline step', () => {
    expect(activeStepFromState(0)).toBe(0);
    expect(activeStepFromState(1)).toBe(0);
    expect(activeStepFromState(3)).toBe(0);
  });

  it('maps finished and aborted to the completion step', () => {
    const completion = STEPPER_PHASES.indexOf('completion');
    expect(activeStepFromState(5)).toBe(completion);
    expect(activeStepFromState(-1)).toBe(completion);
  });
});

describe('technicalMeasurements', () => {
  it('passes raw idle latency, jitter, and packet loss through unchanged', () => {
    const out = technicalMeasurements({
      idleLatency: 12.34,
      loadedLatencyDl: null,
      loadedLatencyUl: null,
      jitterStatus: 1.5,
      packetLoss: 0.7,
    });
    expect(out.idleLatencyMs).toBe(12.34);
    expect(out.jitterMs).toBe(1.5);
    expect(out.packetLossPct).toBe(0.7);
  });

  it('computes the loaded-latency average only when both phases are present', () => {
    expect(
      technicalMeasurements({
        idleLatency: 10,
        loadedLatencyDl: 40,
        loadedLatencyUl: 60,
        jitterStatus: 2,
        packetLoss: 0,
      }).loadedLatencyAvgMs,
    ).toBe(50);

    // Only one phase measured -> average is not yet meaningful.
    expect(
      technicalMeasurements({
        idleLatency: 10,
        loadedLatencyDl: 40,
        loadedLatencyUl: null,
        jitterStatus: 2,
        packetLoss: 0,
      }).loadedLatencyAvgMs,
    ).toBeNull();

    // Neither phase measured.
    expect(
      technicalMeasurements({
        idleLatency: null,
        loadedLatencyDl: null,
        loadedLatencyUl: null,
        jitterStatus: null,
        packetLoss: null,
      }).loadedLatencyAvgMs,
    ).toBeNull();
  });

  it('loaded-latency average matches loadedLatencyAvg and lies between the inputs', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 60000, noNaN: true }),
        fc.double({ min: 0, max: 60000, noNaN: true }),
        (dl, ul) => {
          const avg = technicalMeasurements({
            idleLatency: null,
            loadedLatencyDl: dl,
            loadedLatencyUl: ul,
            jitterStatus: null,
            packetLoss: null,
          }).loadedLatencyAvgMs;
          expect(avg).toBe(loadedLatencyAvg(dl, ul));
          expect(avg).toBeGreaterThanOrEqual(Math.min(dl, ul));
          expect(avg).toBeLessThanOrEqual(Math.max(dl, ul));
        },
      ),
      { numRuns: 100 },
    );
  });
});
