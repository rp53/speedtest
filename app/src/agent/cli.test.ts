import { describe, it, expect } from 'vitest';
import {
  parseConfig,
  runAgent,
  describeOutcome,
  type RunAgentDeps,
} from './cli.js';
import type { CommandRunner } from './collectors.js';
import type { PostFn, PostResult, SleepFn } from './submit.js';

/**
 * Unit tests for the Telemetry_Agent CLI wiring (Task 16.3).
 *
 * Covers config parsing (args + env precedence, validation), the injected
 * collect-then-submit orchestration in `runAgent` (end-to-end with fakes,
 * including the 4-attempt / 3-retry connect-failure path — Req 6.7), and the
 * operator-facing outcome messages (Req 6.7).
 */

const okRunner: CommandRunner = async () => 'Current Wi-Fi Network: LabWiFi\n';

function noopSleep(): SleepFn {
  return async () => {};
}

describe('parseConfig', () => {
  it('reads --id and --url from args', () => {
    const r = parseConfig(['--id', '42', '--url', 'http://p.example']);
    expect(r).toEqual({ ok: true, config: { testResultId: 42, baseUrl: 'http://p.example' } });
  });

  it('supports --id= / --url= forms', () => {
    const r = parseConfig(['--id=7', '--url=http://p.example/']);
    expect(r).toEqual({ ok: true, config: { testResultId: 7, baseUrl: 'http://p.example/' } });
  });

  it('falls back to env vars', () => {
    const r = parseConfig([], {
      TELEMETRY_TEST_RESULT_ID: '99',
      TELEMETRY_BASE_URL: 'http://env.example',
    } as NodeJS.ProcessEnv);
    expect(r).toEqual({
      ok: true,
      config: { testResultId: 99, baseUrl: 'http://env.example' },
    });
  });

  it('args take precedence over env', () => {
    const r = parseConfig(['--id', '1', '--url', 'http://arg.example'], {
      TELEMETRY_TEST_RESULT_ID: '2',
      TELEMETRY_BASE_URL: 'http://env.example',
    } as NodeJS.ProcessEnv);
    expect(r).toEqual({
      ok: true,
      config: { testResultId: 1, baseUrl: 'http://arg.example' },
    });
  });

  it('rejects a missing id', () => {
    const r = parseConfig(['--url', 'http://p.example'], {} as NodeJS.ProcessEnv);
    expect(r.ok).toBe(false);
  });

  it('rejects a non-numeric / non-positive id', () => {
    expect(parseConfig(['--id', 'abc', '--url', 'http://p.example']).ok).toBe(false);
    expect(parseConfig(['--id', '0', '--url', 'http://p.example']).ok).toBe(false);
    expect(parseConfig(['--id', '-3', '--url', 'http://p.example']).ok).toBe(false);
  });

  it('rejects a missing url', () => {
    const r = parseConfig(['--id', '42'], {} as NodeJS.ProcessEnv);
    expect(r.ok).toBe(false);
  });
});

describe('runAgent (collect + submit, injected — Req 6.2, 6.3, 6.7)', () => {
  it('collects and submits successfully, posting the SSID it collected', async () => {
    const calls: Array<{ url: string; payload: unknown }> = [];
    const post: PostFn = async (url, payload) => {
      calls.push({ url, payload });
      return { status: 200 } as PostResult;
    };
    const deps: RunAgentDeps = { run: okRunner, post, platform: 'darwin' };

    const outcome = await runAgent(
      { testResultId: 42, baseUrl: 'http://p.example' },
      deps,
    );

    expect(outcome).toEqual({ kind: 'success', status: 200, attempts: 1 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('http://p.example/api/agent/telemetry');
    const payload = calls[0]!.payload as { test_result_id: number; ssid: string };
    expect(payload.test_result_id).toBe(42);
    expect(payload.ssid).toBe('LabWiFi');
  });

  it('unavailable SSID is submitted as empty and the run still succeeds (Req 6.6)', async () => {
    const failingRunner: CommandRunner = async () => {
      throw new Error('no wifi tool');
    };
    let sent: { ssid: string } | undefined;
    const post: PostFn = async (_url, payload) => {
      sent = payload as unknown as { ssid: string };
      return { status: 200 };
    };

    const outcome = await runAgent(
      { testResultId: 5, baseUrl: 'http://p.example' },
      { run: failingRunner, post, platform: 'darwin' },
    );

    expect(outcome.kind).toBe('success');
    expect(sent?.ssid).toBe('');
  });

  it('exhausts retries and reports connect failure (4 attempts / 3 retries — Req 6.7)', async () => {
    let attempts = 0;
    const post: PostFn = async () => {
      attempts++;
      throw new Error('ETIMEDOUT');
    };

    const outcome = await runAgent(
      { testResultId: 42, baseUrl: 'http://p.example' },
      { run: okRunner, post, sleep: noopSleep(), maxRetries: 3, backoffMs: 1, platform: 'darwin' },
    );

    expect(outcome).toEqual({ kind: 'connect_failed', attempts: 4 });
    expect(attempts).toBe(4);
  });
});

describe('describeOutcome (operator messaging — Req 6.7)', () => {
  it('success -> exit 0', () => {
    const d = describeOutcome({ kind: 'success', status: 200, attempts: 1 });
    expect(d.exitCode).toBe(0);
    expect(d.message).toMatch(/success/i);
  });

  it('rejected -> non-zero exit and a rejection message', () => {
    const d = describeOutcome({ kind: 'rejected', status: 404, body: {}, attempts: 1 });
    expect(d.exitCode).not.toBe(0);
    expect(d.message).toMatch(/rejected/i);
  });

  it('connect_failed -> non-zero exit and a failure message naming the attempts', () => {
    const d = describeOutcome({ kind: 'connect_failed', attempts: 4 });
    expect(d.exitCode).not.toBe(0);
    expect(d.message).toMatch(/failed/i);
    expect(d.message).toContain('4');
  });
});
