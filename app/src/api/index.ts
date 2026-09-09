/**
 * API module.
 *
 * Owns the results submission API and the trend/reporting API
 * (Tasks 9, 10).
 */

export {
  resolveRange,
  DEFAULT_TREND_WINDOW_MS,
  INVALID_TIME_RANGE,
  type RangeResolution,
  type ResolvedRange,
  type InvalidRange,
} from './trends.js';

// Task 9.1 — the `POST /api/results` Fastify plugin and its server-side
// validation seam (Req 3.1, 3.2, 3.3, 3.5, 5.5, 9.6, 2.2, 2.6, 2.7).
export {
  resultsRoutePlugin,
  validateSubmission,
  type ResultsRouteOptions,
  type ValidatedSubmission,
} from './results-route.js';

// Task 10.2 — the `GET /api/trends` Fastify plugin (Req 4.1, 4.5, 4.7).
export {
  trendsRoutePlugin,
  type TrendsRouteOptions,
  type TrendRepository,
  type NoDataResponse,
} from './trends-route.js';

// Task 16.1 — the `POST /api/agent/telemetry` Fastify plugin (Req 6.4, 6.5, 6.6).
export {
  agentTelemetryRoutePlugin,
  validateAgentTelemetry,
  type AgentTelemetryRouteOptions,
  type AgentTelemetryRepository,
} from './agent-telemetry-route.js';

// Task 16.4 — the `GET /agent/download` Fastify plugin (Req 6.1, 6.8).
export {
  agentDownloadRoutePlugin,
  type AgentDownloadRouteOptions,
} from './agent-download-route.js';

// Building catalog — the `GET /api/buildings` Fastify plugin (CSV-driven list).
export {
  buildingsRoutePlugin,
  type BuildingsRouteOptions,
  type BuildingsResponse,
} from './buildings-route.js';
