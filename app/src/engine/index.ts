/**
 * Engine module.
 *
 * Owns the derived measurement metrics (packet loss, loaded-latency average)
 * and the engine-state to stepper-phase mapping that support the patched
 * LibreSpeed Speed_Test_Engine (Tasks 6, 13).
 */

/**
 * Compute packet loss as a percentage of probes that received no response.
 *
 * Packet loss is defined as `failed / total * 100` (design.md, component 1;
 * Req 1.6). The result is a percentage in the range `[0, 100]` and is
 * monotonically non-decreasing in `failed` for a fixed `total`.
 *
 * Callers are expected to pass a valid probe count where `total > 0` and
 * `0 <= failed <= total`. To keep the function total and to guarantee the
 * bounded-percentage invariant even for out-of-range inputs, the result is
 * clamped to `[0, 100]` and a `total <= 0` yields `0` (no probes issued means
 * no observable loss).
 *
 * @param failed - Number of probes that errored or timed out (loss events).
 * @param total - Total number of probes issued across the test.
 * @returns Packet loss percentage in `[0, 100]`.
 */
export function packetLossPct(failed: number, total: number): number {
  if (total <= 0) {
    return 0;
  }
  const pct = (failed / total) * 100;
  if (pct < 0) {
    return 0;
  }
  if (pct > 100) {
    return 100;
  }
  return pct;
}

/**
 * Compute the loaded-latency average from the download- and upload-phase
 * loaded latencies.
 *
 * The loaded-latency average is the arithmetic mean of the two load phases,
 * `(dl + ul) / 2` (design.md, component 1; Req 1.8, 10.3, 10.5). By the mean
 * property the result always lies between the smaller and larger of the two
 * inputs (inclusive).
 *
 * @param dl - Loaded latency measured during the download phase, in ms.
 * @param ul - Loaded latency measured during the upload phase, in ms.
 * @returns The mean loaded latency, in ms.
 */
export function loadedLatencyAvg(dl: number, ul: number): number {
  return (dl + ul) / 2;
}

import type { EngineTestState } from '../types';

/**
 * A stepper progress phase shown in the Live_Test_View.
 *
 * The stepper surfaces exactly four phases in order (Req 10.4):
 *   idle baseline -> download -> upload -> completion
 *
 * `phaseForState` collapses the finer-grained engine state machine
 * (`EngineTestState`) onto these four phases so the UI can highlight the
 * currently active step.
 */
export type Phase = 'idle-baseline' | 'download' | 'upload' | 'completion';

/**
 * Map an engine test state to exactly one stepper phase (Req 10.4,
 * Property 24: single-valued and correct).
 *
 * The engine state machine (`EngineTestState`) is finer-grained than the
 * four-phase stepper, so several states collapse onto a single phase:
 *
 *  - `0` (not started) and `1` (starting): the test has not yet applied load;
 *    the idle latency is measured before load (Req 1.3), so these belong to
 *    the initial `idle-baseline` phase.
 *  - `3` (ping/jitter): the idle/unloaded latency and jitter measurement; it
 *    is not a load phase, so it also maps to `idle-baseline`.
 *  - `2` (download): the download load phase -> `download`.
 *  - `4` (upload): the upload load phase -> `upload`.
 *  - `5` (finished): the test has completed -> `completion`.
 *  - `-1` (aborted): a terminal state in which the test is over; it maps to
 *    the terminal `completion` phase so the stepper leaves the active-load
 *    steps rather than resetting to the baseline.
 *
 * The function is total (defined for every `EngineTestState`) and
 * single-valued (returns exactly one `Phase`). The parameter is typed as
 * `EngineTestState`; the exhaustive `switch` plus a `never`-typed default
 * guards against any future state being left unmapped.
 *
 * @param state - The current engine test state.
 * @returns The single stepper phase corresponding to `state`.
 */
export function phaseForState(state: EngineTestState): Phase {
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
    default: {
      // Exhaustiveness guard: if a new EngineTestState is introduced, this
      // line fails to type-check until the switch above is updated.
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
}
