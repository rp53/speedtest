/**
 * Live_Test_View pure logic (Task 14.2).
 *
 * The Live_Test_View renders four live visualizations on top of the patched
 * Speed_Test_Engine status stream (design.md "Layout during a test"):
 *
 *  1. an animated latency ring (Req 10.1),
 *  2. symmetric download / upload panels with live Mbps + progress (Req 10),
 *  3. a phase stepper (idle baseline -> download -> upload -> completion) that
 *     highlights the active phase using `phaseForState` (Req 10.4), and
 *  4. a technical measurements panel surfacing idle latency, loaded-latency
 *     average, jitter, and packet loss (Req 10.3).
 *
 * This module owns the **pure** decision surface shared by the browser
 * bootstrap (`public/app/live-view.js` re-implements the same rules for the
 * no-bundler static asset) so the mapping/derivation is directly unit-testable
 * and cannot drift between the two. Rendering, canvas, and theme reads live in
 * the browser layer; nothing here touches the DOM or CSS.
 *
 *  - `STEPPER_PHASES` / `activeStepFromState` drive the stepper highlight
 *    (Req 10.4). `activeStepFromState` is a thin, index-returning companion to
 *    the engine's `phaseForState` so the browser can highlight the active step
 *    without re-deriving the ordering.
 *  - `loadedLatencyAvg` is re-exported from the engine module so the technical
 *    panel and the completion view compute the same mean (Req 1.8, 10.3, 10.5).
 *  - `technicalMeasurements` projects a raw `EngineStatus` tick onto the four
 *    technical-panel values, applying the loaded-latency average.
 *
 * Requirements: 10.1, 10.3, 10.4, 10.6
 */

import type { EngineStatus, EngineTestState } from '../types.js';
import { loadedLatencyAvg, phaseForState, type Phase } from '../engine/index.js';

export { loadedLatencyAvg, phaseForState };
export type { Phase };

/**
 * The four stepper phases, in display order (Req 10.4):
 * idle baseline -> download -> upload -> completion.
 *
 * The order is the source of truth the browser stepper renders and the index
 * `activeStepFromState` returns, so the two never disagree.
 */
export const STEPPER_PHASES: readonly Phase[] = [
  'idle-baseline',
  'download',
  'upload',
  'completion',
];

/**
 * Human-facing labels for each stepper phase, keyed by phase id. Exported so
 * the browser stepper and any test asserting the labels share one source.
 */
export const STEPPER_LABELS: Readonly<Record<Phase, string>> = {
  'idle-baseline': 'Idle baseline',
  download: 'Download',
  upload: 'Upload',
  completion: 'Completion',
};

/**
 * Map an engine test state to the index of the active stepper phase within
 * {@link STEPPER_PHASES} (Req 10.4).
 *
 * Built on the engine's {@link phaseForState}, so the stepper highlight is
 * consistent with the single-valued phase mapping (Property 24). Because every
 * {@link Phase} appears exactly once in {@link STEPPER_PHASES}, the returned
 * index is always in `[0, STEPPER_PHASES.length)` and single-valued.
 *
 * @param state The current engine test state.
 * @returns The 0-based index of the active phase in {@link STEPPER_PHASES}.
 */
export function activeStepFromState(state: EngineTestState): number {
  return STEPPER_PHASES.indexOf(phaseForState(state));
}

/**
 * The four raw values surfaced by the technical measurements panel (Req 10.3).
 *
 * Each is the raw technical metric with no letter/word grade (Req 10.8). A
 * value is `null` when the underlying measurement has not yet been produced.
 */
export interface TechnicalMeasurements {
  /** Idle latency measured before load, in ms. */
  idleLatencyMs: number | null;
  /** Mean of the download- and upload-phase loaded latencies, in ms. */
  loadedLatencyAvgMs: number | null;
  /** Jitter, in ms. */
  jitterMs: number | null;
  /** Packet loss, as a percentage in [0, 100]. */
  packetLossPct: number | null;
}

/**
 * Project a raw engine status tick onto the technical-measurements panel
 * values (Req 10.3).
 *
 * The loaded-latency average is computed via {@link loadedLatencyAvg} only when
 * **both** phase latencies are present; when only one (or neither) has been
 * measured, the average is reported as `null` so the panel shows a not-yet
 * state rather than a misleading half-mean. All other fields pass through
 * unchanged as raw values (no grading, Req 10.8).
 *
 * @param status An engine status tick (or a partial subset of it).
 * @returns The four technical-panel values.
 */
export function technicalMeasurements(
  status: Pick<
    EngineStatus,
    'idleLatency' | 'loadedLatencyDl' | 'loadedLatencyUl' | 'jitterStatus' | 'packetLoss'
  >,
): TechnicalMeasurements {
  const dl = status.loadedLatencyDl;
  const ul = status.loadedLatencyUl;
  const loadedAvg =
    typeof dl === 'number' && typeof ul === 'number' ? loadedLatencyAvg(dl, ul) : null;

  return {
    idleLatencyMs: status.idleLatency,
    loadedLatencyAvgMs: loadedAvg,
    jitterMs: status.jitterStatus,
    packetLossPct: status.packetLoss,
  };
}
