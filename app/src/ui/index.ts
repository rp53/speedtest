/**
 * UI module.
 *
 * Owns the Live_Test_View pieces served by the app service and the pure
 * responsive-layout selection (`selectLayout`) (Task 14).
 *
 * Task 14.1 contributes the pure pre-test-flow decision surface (data-notice
 * acknowledgement + Location/Ticket validation + auth gating), exported here
 * from `./pre-test`. The browser bootstrap for the pre-test UI lives outside
 * the bundle as a static asset under `public/app/` (`pre-test.js` / `.css`)
 * and re-implements the same rules for the no-bundler runtime.
 */

// Task 14.1 — pre-test flow pure logic (Req 2.1, 2.2, 2.6, 2.7, 5.8, 9.1, 9.2).
export {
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
  type DataCategory,
  type PreTestState,
  type StartBlocker,
} from './pre-test.js';

// Task 14.2 — live-view pure logic (Req 10.1, 10.3, 10.4, 10.6).
export {
  STEPPER_PHASES,
  STEPPER_LABELS,
  activeStepFromState,
  technicalMeasurements,
  loadedLatencyAvg,
  phaseForState,
  type Phase,
  type TechnicalMeasurements,
} from './live-view.js';

// Task 14.4 — completion / results-submission pure logic (Req 2.3, 2.4, 9.1,
// 10.5, 10.8). The live throughput/latency chart and the downloadable
// Telemetry_Agent affordance have been removed; the browser captures telemetry
// directly (see src/agent/collectors.ts) so the completion view no longer
// surfaces an agent download link.
export {
  buildSubmissionBody,
  formatCompletionView,
  shouldSubmit,
  type PreTestMetadata,
  type CompletionMetric,
  type CompletionView,
} from './completion.js';

// Task 14.6 — responsive / mobile layout pure logic (Req 10.9, 10.10, 10.13).
export {
  MOBILE_MAX_WIDTH,
  TABLET_MAX_WIDTH,
  selectLayout,
  canvasPixelSize,
  type Layout,
  type CanvasPixelSize,
} from './responsive.js';
