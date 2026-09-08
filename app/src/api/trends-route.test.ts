import { describe, it, expect, afterEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import type { TrendRepository } from './trends-route.js';
import { DEFAULT_TREND_WINDOW_MS } from './trends.js';
import type { TrendRow } from '../types.js';

/**
 * A fake trend repository that records the (from, to) it was called with and
 * returns a fixed, already-ordered set of rows so the HTTP handler can be
 * exercised without a database.
 */
function fakeTrendRepo(
  rows: TrendRow[],
): TrendRepository & { calls: Array<{ from: Date; to: Date }> } {
  const repo: TrendRepository & { calls: Array<{ from: Date; to: Date }> } = {
    calls: [],
    async trendByBuilding(from: Date, to: Date): Promise<TrendRow[]> {
      repo.calls.push({ from, to });
      return rows;
    },
  };
  return repo;
}

/** Two buildings, already ordered by avg_dl_mbps ascending (as the SQL emits). */
function sampleRows(): TrendRow[] {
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

describe('GET /api/trends (integration via app.inject)', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  it('valid range -> 200 with the aggregated rows (ordered by avg_dl_mbps asc)', async () => {
    const rows = sampleRows();
    const repo = fakeTrendRepo(rows);
    app = await buildApp({ trendsRepository: repo });

    const res = await app.inject({
      method: 'GET',
      url: '/api/trends?from=2024-01-01T00:00:00.000Z&to=2024-01-31T00:00:00.000Z',
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(rows);
    // The parsed bounds are passed through to the aggregation query verbatim.
    expect(repo.calls).toHaveLength(1);
    expect(repo.calls[0].from.toISOString()).toBe('2024-01-01T00:00:00.000Z');
    expect(repo.calls[0].to.toISOString()).toBe('2024-01-31T00:00:00.000Z');
  });

  it('from > to -> 400 invalid_time_range and no query is run (state preserved)', async () => {
    const repo = fakeTrendRepo(sampleRows());
    const querySpy = vi.spyOn(repo, 'trendByBuilding');
    app = await buildApp({ trendsRepository: repo });

    const res = await app.inject({
      method: 'GET',
      url: '/api/trends?from=2024-02-01T00:00:00.000Z&to=2024-01-01T00:00:00.000Z',
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_time_range' });
    // Rejected before touching the DAL: reporting state is preserved (Req 4.5).
    expect(querySpy).not.toHaveBeenCalled();
  });

  it('malformed ISO bound -> 400 invalid_time_range', async () => {
    const repo = fakeTrendRepo(sampleRows());
    const querySpy = vi.spyOn(repo, 'trendByBuilding');
    app = await buildApp({ trendsRepository: repo });

    const res = await app.inject({
      method: 'GET',
      url: '/api/trends?from=not-a-date',
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_time_range' });
    expect(querySpy).not.toHaveBeenCalled();
  });

  it('requested building with no rows in range -> explicit no-data indicator (Req 4.7)', async () => {
    // The aggregation returns rows for other buildings but not the requested one.
    const repo = fakeTrendRepo(sampleRows());
    app = await buildApp({ trendsRepository: repo });

    const res = await app.inject({
      method: 'GET',
      url: '/api/trends?building=Nueces',
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ building: 'Nueces', noData: true });
  });

  it('requested building with data -> 200 with just that building row', async () => {
    const repo = fakeTrendRepo(sampleRows());
    app = await buildApp({ trendsRepository: repo });

    const res = await app.inject({
      method: 'GET',
      url: '/api/trends?building=Comal',
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      {
        building: 'Comal',
        count: 3,
        avg_dl_mbps: 42.5,
        avg_ul_mbps: 10.25,
        avg_ping_ms: 15.5,
        avg_jitter_ms: 2.1,
      },
    ]);
  });

  it('absent range -> applies the 30-day default window ending at now (Req 4.4)', async () => {
    const rows = sampleRows();
    const repo = fakeTrendRepo(rows);
    const now = new Date('2024-06-15T12:00:00.000Z');
    app = await buildApp({ trendsRepository: repo, now: () => now });

    const res = await app.inject({ method: 'GET', url: '/api/trends' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(rows);
    // resolveRange applied: [now - 30 days, now].
    expect(repo.calls).toHaveLength(1);
    expect(repo.calls[0].to.getTime()).toBe(now.getTime());
    expect(repo.calls[0].from.getTime()).toBe(now.getTime() - DEFAULT_TREND_WINDOW_MS);
  });
});
