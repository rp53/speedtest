import { describe, it, expect, vi } from 'vitest';
import { createRetentionRepository, type ParameterizedPool } from './retention-repository.js';

describe('createRetentionRepository', () => {
  it('deletes with a parameterized strict-age predicate and returns the row count', async () => {
    const query = vi.fn().mockResolvedValue({ rowCount: 3 });
    const pool: ParameterizedPool = { query };
    const repo = createRetentionRepository(pool);

    const now = new Date('2024-01-31T00:00:00.000Z');
    const deleted = await repo.deleteExpired(now, 30);

    expect(deleted).toBe(3);
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    // Strict `<` mirrors isExpired's `now - ts > retentionDays`.
    expect(sql).toMatch(/DELETE FROM test_results/i);
    expect(sql).toMatch(/timestamp\s*<\s*\(\$1/i);
    // Parameterized — values passed as params, not interpolated.
    expect(params).toEqual([now.toISOString(), '30']);
  });

  it('treats a null rowCount as zero deletions', async () => {
    const pool: ParameterizedPool = {
      query: vi.fn().mockResolvedValue({ rowCount: null }),
    };
    const repo = createRetentionRepository(pool);
    await expect(repo.deleteExpired(new Date(), 7)).resolves.toBe(0);
  });
});
