/**
 * `GET /api/trends` — the Trend / Reporting API HTTP handler (Task 10.2).
 *
 * Registered as a Fastify plugin. Composes the pure range-resolution logic
 * (`resolveRange`, `trends.ts`) with the parameterized aggregation SQL in the
 * data access layer (`db/testResults.ts` — `trendByBuilding`) to serve the
 * Trend_Report described in design.md ("3. Trend / Reporting API").
 *
 * Query: `GET /api/trends?from=<ISO8601>&to=<ISO8601>&building=<optional>`
 *
 * Behavior (Req 4.1, 4.5, 4.7):
 *  - `from`/`to` are parsed as ISO-8601 instants. When a bound is absent it is
 *    left `undefined` so `resolveRange` applies the 30-day default (Req 4.4);
 *    when a bound is present but not a valid date, the request is rejected as
 *    `invalid_time_range` (a malformed range cannot be honored) (Req 4.5).
 *  - `resolveRange(from, to, now())` decides the concrete `[from, to]`. On an
 *    inverted range (`from > to`) it returns `invalid_time_range`, which maps to
 *    `400 { "error": "invalid_time_range" }`; the handler performs no mutation
 *    on this path, so the current reporting state is preserved (Req 4.5).
 *  - On a valid range the handler calls `repository.trendByBuilding(from, to)`,
 *    which runs the aggregation SQL (group by building, count + 2-decimal
 *    averages, inclusive range, ordered by `avg_dl_mbps` ascending — Req 4.2,
 *    4.3, 4.6) and returns the already-ordered rows.
 *  - When a specific `building` is requested and it has no results in range
 *    (it is absent from the aggregated rows), the handler returns an explicit
 *    "no data" indicator `200 { "building": <name>, "noData": true }` for that
 *    selection (Req 4.7). When no `building` filter is supplied, the full set of
 *    aggregated rows is returned as an array.
 *
 * The aggregation itself is not re-implemented here: this handler is a thin
 * composition of the pure range logic and the DAL query, so the SQL/type
 * behavior can be property-tested against a real database (Tasks 10.3, 10.4)
 * independently of the HTTP surface.
 *
 * Injection: the repository (a subset exposing only `trendByBuilding`) and the
 * clock are injectable via plugin options so tests can supply fakes and a fixed
 * `now`. In production `buildApp` passes a repository built from the TLS pool.
 *
 * Requirements: 4.1, 4.5, 4.7
 */

import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import type { TrendRow } from '../types.js';
import { resolveRange, INVALID_TIME_RANGE } from './trends.js';

/**
 * The minimal data-access surface the trends route needs: just the aggregation
 * query. `TestResultsRepository` satisfies this, but narrowing the dependency
 * keeps the route decoupled from the rest of the DAL and easy to fake in tests.
 */
export interface TrendRepository {
  /**
   * Aggregate results by building over the inclusive range `[from, to]`,
   * returning rows ordered by `avg_dl_mbps` ascending (Req 4.2, 4.3, 4.6).
   */
  trendByBuilding(from: Date, to: Date): Promise<TrendRow[]>;
}

/** Options for the trends-route plugin. */
export interface TrendsRouteOptions {
  /**
   * Data access layer used to run the trend aggregation. Injectable so tests
   * can supply a fake; in production `buildApp` builds one from the TLS pool.
   */
  repository: TrendRepository;
  /**
   * Clock seam supplying "now" for the 30-day default window (Req 4.4).
   * Injectable so tests can pin the reference instant. Defaults to `Date.now`.
   */
  now?: () => Date;
}

/** The query-string shape accepted by `GET /api/trends`. */
interface TrendsQuery {
  from?: string;
  to?: string;
  building?: string;
}

/**
 * The explicit "no data available" indicator returned when a specifically
 * requested building has no results in the resolved range (Req 4.7).
 */
export interface NoDataResponse {
  building: string;
  noData: true;
}

/**
 * Parse an optional ISO-8601 query value into a `Date`.
 *
 * Returns:
 *  - `undefined` when the value is absent/empty (so `resolveRange` applies the
 *    default for that bound — Req 4.4);
 *  - a `Date` when the value parses to a valid instant;
 *  - `null` when the value is present but not a valid date (the caller rejects
 *    the request as `invalid_time_range`).
 */
function parseBound(value: string | undefined): Date | undefined | null {
  if (value === undefined || value === '') return undefined;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Fastify plugin registering `GET /api/trends`.
 *
 * Composes `resolveRange` with `repository.trendByBuilding` and applies the
 * no-data indicator for an empty specific-building selection.
 */
export const trendsRoutePlugin: FastifyPluginAsync<TrendsRouteOptions> = async (
  app: FastifyInstance,
  opts: TrendsRouteOptions,
) => {
  const { repository } = opts;
  const now = opts.now ?? (() => new Date());

  app.get<{ Querystring: TrendsQuery }>('/api/trends', async (request, reply) => {
    const { building } = request.query;

    // 1. Parse the ISO bounds. Absent -> undefined (apply default); present but
    //    malformed -> reject as invalid_time_range without touching state.
    const from = parseBound(request.query.from);
    const to = parseBound(request.query.to);
    if (from === null || to === null) {
      return reply.code(400).send({ error: INVALID_TIME_RANGE });
    }

    // 2. Resolve the concrete range (30-day default + inverted-range rejection).
    //    On rejection we return 400 and perform no mutation, preserving the
    //    current reporting state (Req 4.5).
    const range = resolveRange(from, to, now());
    if (!range.ok) {
      return reply.code(400).send({ error: range.error });
    }

    // 3. Run the aggregation SQL; rows arrive ordered by avg_dl_mbps ascending
    //    (Req 4.2, 4.3, 4.6).
    const rows = await repository.trendByBuilding(range.from, range.to);

    // 4. When a specific building is requested and it is absent from the
    //    aggregated rows, return the explicit no-data indicator (Req 4.7).
    if (building !== undefined && building !== '') {
      const match = rows.find((row) => row.building === building);
      if (match === undefined) {
        const noData: NoDataResponse = { building, noData: true };
        return reply.code(200).send(noData);
      }
      // A specific building was requested and has data: return just its row.
      return reply.code(200).send([match]);
    }

    // 5. No building filter: return the full ordered set of aggregated rows.
    return reply.code(200).send(rows);
  });
};

export default trendsRoutePlugin;
