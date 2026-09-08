import { describe, it, expect, vi } from 'vitest';
import {
  createTestResultsRepository,
  type QueryablePool,
  type InsertTestResult,
} from './testResults.js';

/** A minimal insertable row with all optional fields present. */
function fullRow(): InsertTestResult {
  return {
    dl_mbps: 100.5,
    ul_mbps: 50.25,
    ping_ms: 12.34,
    jitter_ms: 1.23,
    idle_latency_ms: 10,
    loaded_latency_dl_ms: 20,
    loaded_latency_ul_ms: 30,
    packet_loss_pct: 0.5,
    isp: 'TXST-NET',
    building: 'Comal',
    room: '101',
    ticket_number: 'INC-1',
    client_log: 'log',
    ip: '10.0.0.1',
    ua: 'agent/1.0',
    user_upn: 'user@txstate.edu',
    user_display_name: 'Test User',
    ssid: null,
    network_info: null,
    os_info: null,
    public_ip: null,
    private_ip: null,
    server_observed_ip: null,
  };
}

describe('createTestResultsRepository.insertTestResult', () => {
  it('runs BEGIN/INSERT/COMMIT and returns the new id from RETURNING', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [], rowCount: null }) // BEGIN
      .mockResolvedValueOnce({ rows: [{ id: 42 }], rowCount: 1 }) // INSERT
      .mockResolvedValueOnce({ rows: [], rowCount: null }); // COMMIT
    const pool: QueryablePool = { query };
    const repo = createTestResultsRepository(pool);

    const id = await repo.insertTestResult(fullRow());

    expect(id).toBe(42);
    const calls = query.mock.calls.map((c) => c[0] as string);
    expect(calls[0]).toBe('BEGIN');
    expect(calls[1]).toMatch(/INSERT INTO test_results/i);
    expect(calls[1]).toMatch(/RETURNING id/i);
    expect(calls[2]).toBe('COMMIT');
  });

  it('parameterizes all insert values (no interpolation) with $n placeholders', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [], rowCount: null })
      .mockResolvedValueOnce({ rows: [{ id: 1 }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: null });
    const repo = createTestResultsRepository({ query });

    await repo.insertTestResult(fullRow());

    const [sql, params] = query.mock.calls[1] as [string, unknown[]];
    // Placeholder count matches param count.
    const placeholders = sql.match(/\$\d+/g) ?? [];
    expect(placeholders.length).toBe(params.length);
    // First metric value is passed as a bound parameter, not interpolated.
    expect(params[0]).toBe(100.5);
    expect(sql).not.toContain('100.5');
  });

  it('maps omitted/undefined optional fields to SQL NULL', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [], rowCount: null })
      .mockResolvedValueOnce({ rows: [{ id: 7 }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: null });
    const repo = createTestResultsRepository({ query });

    // Build a row where optional fields are undefined/null.
    const row = fullRow();
    // @ts-expect-error simulate an omitted optional field
    delete row.isp;
    row.building = null;
    row.packet_loss_pct = null;

    await repo.insertTestResult(row);

    const [, params] = query.mock.calls[1] as [string, unknown[]];
    // Every param is either a value or null — never undefined.
    expect(params.every((p) => p !== undefined)).toBe(true);
    // The omitted isp and null building/packet_loss are null.
    expect(params).toContain(null);
  });

  it('rolls back and rethrows when the INSERT fails', async () => {
    const boom = new Error('insert failed');
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [], rowCount: null }) // BEGIN
      .mockRejectedValueOnce(boom) // INSERT
      .mockResolvedValueOnce({ rows: [], rowCount: null }); // ROLLBACK
    const repo = createTestResultsRepository({ query });

    await expect(repo.insertTestResult(fullRow())).rejects.toThrow('insert failed');
    const calls = query.mock.calls.map((c) => c[0] as string);
    expect(calls).toContain('ROLLBACK');
  });
});

describe('createTestResultsRepository.getTestResultById', () => {
  it('returns null when no row exists', async () => {
    const repo = createTestResultsRepository({
      query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
    });
    await expect(repo.getTestResultById(999)).resolves.toBeNull();
  });

  it('coerces NUMERIC strings to numbers and preserves nulls', async () => {
    const repo = createTestResultsRepository({
      query: vi.fn().mockResolvedValue({
        rows: [
          {
            id: '5',
            timestamp: new Date('2024-01-01T00:00:00Z'),
            dl_mbps: '100.50',
            ul_mbps: '50.25',
            ping_ms: '12.34',
            jitter_ms: '1.23',
            idle_latency_ms: null,
            loaded_latency_dl_ms: null,
            loaded_latency_ul_ms: null,
            packet_loss_pct: null,
            ip: null,
            isp: null,
            ua: null,
            building: 'Comal',
            room: null,
            ticket_number: null,
            user_upn: null,
            user_display_name: null,
            ssid: null,
            network_info: null,
            os_info: null,
            public_ip: null,
            private_ip: null,
            server_observed_ip: null,
            client_log: null,
          },
        ],
        rowCount: 1,
      }),
    });

    const row = await repo.getTestResultById(5);
    expect(row?.id).toBe(5);
    expect(row?.dl_mbps).toBe(100.5);
    expect(row?.ul_mbps).toBe(50.25);
    expect(row?.idle_latency_ms).toBeNull();
    expect(row?.building).toBe('Comal');
  });
});

describe('createTestResultsRepository.updateAgentTelemetry', () => {
  it('parameterizes the update and returns true when a row is updated', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 1 });
    const repo = createTestResultsRepository({ query });

    const ok = await repo.updateAgentTelemetry(3, {
      ssid: 'wifi',
      network_info: 'eth0',
      os_info: 'macOS',
    });

    expect(ok).toBe(true);
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toMatch(/UPDATE test_results/i);
    expect(sql).toMatch(/WHERE id = \$1/i);
    expect(params).toEqual([3, 'wifi', 'eth0', 'macOS']);
  });

  it('returns false when no row matched the id', async () => {
    const repo = createTestResultsRepository({
      query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
    });
    await expect(
      repo.updateAgentTelemetry(999, { ssid: '', network_info: '', os_info: '' }),
    ).resolves.toBe(false);
  });

  it('accepts empty-string telemetry fields as provided', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 1 });
    const repo = createTestResultsRepository({ query });
    await repo.updateAgentTelemetry(1, { ssid: '', network_info: '', os_info: '' });
    const [, params] = query.mock.calls[0] as [string, unknown[]];
    expect(params).toEqual([1, '', '', '']);
  });
});

describe('createTestResultsRepository.queryByBuilding', () => {
  it('filters by building via a bound parameter', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 0 });
    const repo = createTestResultsRepository({ query });

    await repo.queryByBuilding('Comal');

    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toMatch(/WHERE building = \$1/i);
    expect(params).toEqual(['Comal']);
  });
});

describe('createTestResultsRepository.trendByBuilding', () => {
  it('uses the design SQL: group by building, ROUND averages, order by avg_dl asc, inclusive range', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 0 });
    const repo = createTestResultsRepository({ query });

    const from = new Date('2024-01-01T00:00:00Z');
    const to = new Date('2024-01-31T00:00:00Z');
    await repo.trendByBuilding(from, to);

    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toMatch(/GROUP BY building/i);
    expect(sql).toMatch(/ROUND\(AVG\(dl_mbps\)::numeric,\s*2\)/i);
    expect(sql).toMatch(/timestamp >= \$1 AND timestamp <= \$2/i);
    expect(sql).toMatch(/ORDER BY avg_dl_mbps ASC/i);
    expect(params).toEqual([from.toISOString(), to.toISOString()]);
  });

  it('coerces aggregate NUMERIC/COUNT strings to numbers', async () => {
    const repo = createTestResultsRepository({
      query: vi.fn().mockResolvedValue({
        rows: [
          {
            building: 'Comal',
            count: '3',
            avg_dl_mbps: '100.50',
            avg_ul_mbps: '50.25',
            avg_ping_ms: '12.34',
            avg_jitter_ms: '1.23',
          },
        ],
        rowCount: 1,
      }),
    });

    const rows = await repo.trendByBuilding(new Date(), new Date());
    expect(rows[0]).toEqual({
      building: 'Comal',
      count: 3,
      avg_dl_mbps: 100.5,
      avg_ul_mbps: 50.25,
      avg_ping_ms: 12.34,
      avg_jitter_ms: 1.23,
    });
  });
});
