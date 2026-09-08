import { describe, it, expect, afterEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import type { TrendRepository } from './trends-route.js';
import type { TrendRow } from '../types.js';

/**
 * Task 10.5 — unit/integration test for the empty-building selection path of
 * `GET /api/trends`.
 *
 * Requirement 4.7: IF a requested building has no Test_Results within the
 * requested time range, THEN THE Portal SHALL display a message indicating no
 * data is available for that selection. The HTTP surface expresses this as an
 * explicit `200 { building: <name>, noData: true }` indicator.
 *
 * The existing `trends-route.test.ts` exercises the broader route contract
 * (valid range, ordering, invalid-range rejection). This file is a focused
 * deliverable that isolates the no-data indicator across two distinct empty
 * selections: (a) other buildings have data but the requested one does not,
 * and (b) the aggregation is entirely empty. Test names are intentionally
 * distinct from the sibling file to avoid collisions.
 */

/** A fake trend repository that returns a fixed set of aggregated rows. */
function fakeTrendRepo(rows: TrendRow[]): TrendRepository {
  return {
    async trendByBuilding(): Promise<TrendRow[]> {
      return rows;
    },
  };
}

/** Rows for buildings other than the one requested in the empty-selection cases. */
function otherBuildingRows(): TrendRow[] {
  return [
    {
      building: 'Comal',
      count: 3,
      avg_dl_mbps: 42.5,
      avg_ul_mbps: 10.25,
      avg_ping_ms: 15.5,
      avg_jitter_ms: 2.1,
    },
    {
      building: 'Alkek',
      count: 5,
      avg_dl_mbps: 310.0,
      avg_ul_mbps: 120.0,
      avg_ping_ms: 8.0,
      avg_jitter_ms: 1.0,
    },
  ];
}

describe('GET /api/trends — empty building selection (Task 10.5, Req 4.7)', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  it('a requested building absent from non-empty aggregation yields the no-data indicator', async () => {
    // Aggregation has rows for other buildings, but not the requested "Nueces".
    app = await buildApp({ trendsRepository: fakeTrendRepo(otherBuildingRows()) });

    const res = await app.inject({
      method: 'GET',
      url: '/api/trends?building=Nueces',
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ building: 'Nueces', noData: true });
  });

  it('a requested building against an empty aggregation yields the no-data indicator', async () => {
    // No results at all in range: the requested building necessarily has none.
    app = await buildApp({ trendsRepository: fakeTrendRepo([]) });

    const res = await app.inject({
      method: 'GET',
      url: '/api/trends?building=Encino',
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ building: 'Encino', noData: true });
  });
});
