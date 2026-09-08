import { describe, it, expect, vi } from 'vitest';
import {
  submitTelemetry,
  intakeUrl,
  type PostFn,
  type PostResult,
  type SleepFn,
} from './submit.js';
import type { CollectedTelemetry } from './collectors.js';

/**
 * Unit tests for the Telemetry_Agent submit-with-retry logic (Task 16.3,
 * Req 6.3, 6.7).
 *
 * The HTTP client (`post`) and the backoff `sleep` are injected fakes, so these
 * tests exercise the full retry policy instantly, with no network and no real
 * 30s waits. Assertions focus on:
 *  - a 200 posts the right body and reports success (Req 6.4);
 *  - a definitive HTTP response (404) is NOT retried (Req 6.5);
 *  - a connect failure retries up to 3 times then reports failure —
 *    exactly 4 total attempts / 3 retries (Req 6.7).
 */

const telemetry: CollectedTelemetry = {
  ssid: 'TXST-WiFi',
  network_info: 'en0: 10.0.0.5',
  os_info: 'darwin 24.1.0 (arm64) host=mymac',
};

/** A fake sleep that never actually waits (records the backoff durations). */
function fakeSleep(): SleepFn & { waits: number[] } {
  const waits: number[] = [];
  const fn = (async (ms: number) => {
    waits.push(ms);
  }) as SleepFn & { waits: number[] };
  fn.waits = waits;
  return fn;
}

describe('intakeUrl', () => {
  it('appends the intake path, tolerating a trailing slash', () => {
    expect(intakeUrl('http://p.example')).toBe('http://p.example/api/agent/telemetry');
    expect(intakeUrl('http://p.example/')).toBe('http://p.example/api/agent/telemetry');
    expect(intakeUrl('http://p.example///')).toBe('http://p.example/api/agent/telemetry');
  });
});

describe('submitTelemetry — success (Req 6.3, 6.4)', () => {
  it('posts the correct body to the intake URL and returns success on 200', async () => {
    const post = vi.fn<Parameters<PostFn>, ReturnType<PostFn>>(async () => ({
      status: 200,
      body: { updated: true },
    }));

    const outcome = await submitTelemetry('http://portal.example', 42, telemetry, {
      post,
    });

    expect(outcome).toEqual({ kind: 'success', status: 200, attempts: 1 });
    expect(post).toHaveBeenCalledTimes(1);
    const [url, payload] = post.mock.calls[0]!;
    expect(url).toBe('http://portal.example/api/agent/telemetry');
    expect(payload).toEqual({
      test_result_id: 42,
      ssid: 'TXST-WiFi',
      network_info: 'en0: 10.0.0.5',
      os_info: 'darwin 24.1.0 (arm64) host=mymac',
    });
  });

  it('submits empty-string fields as-is (Req 6.6)', async () => {
    const post = vi.fn<Parameters<PostFn>, ReturnType<PostFn>>(async () => ({
      status: 200,
    }));
    const empty: CollectedTelemetry = { ssid: '', network_info: '', os_info: '' };

    await submitTelemetry('http://portal.example', 7, empty, { post });

    expect(post.mock.calls[0]![1]).toEqual({
      test_result_id: 7,
      ssid: '',
      network_info: '',
      os_info: '',
    });
  });
});

describe('submitTelemetry — definitive rejection is not retried (Req 6.5)', () => {
  it('returns rejected on 404 without retrying', async () => {
    const post = vi.fn<Parameters<PostFn>, ReturnType<PostFn>>(async () => ({
      status: 404,
      body: { error: 'test_result_not_found' },
    }));
    const sleep = fakeSleep();

    const outcome = await submitTelemetry('http://portal.example', 999, telemetry, {
      post,
      sleep,
      maxRetries: 3,
      backoffMs: 5,
    });

    expect(outcome).toEqual({
      kind: 'rejected',
      status: 404,
      body: { error: 'test_result_not_found' },
      attempts: 1,
    });
    expect(post).toHaveBeenCalledTimes(1);
    expect(sleep.waits).toHaveLength(0);
  });
});

describe('submitTelemetry — connect failure retry policy (Req 6.7)', () => {
  it('retries up to 3 times then reports failure: 4 attempts, 3 retries', async () => {
    // Always a connect failure (post rejects) -> exhaust all attempts.
    const post = vi.fn<Parameters<PostFn>, ReturnType<PostFn>>(async () => {
      throw new Error('ETIMEDOUT');
    });
    const sleep = fakeSleep();

    const outcome = await submitTelemetry('http://portal.example', 42, telemetry, {
      post,
      sleep,
      timeoutMs: 30_000,
      maxRetries: 3,
      backoffMs: 1_000,
    });

    expect(outcome).toEqual({ kind: 'connect_failed', attempts: 4 });
    // 1 initial + 3 retries = 4 total attempts.
    expect(post).toHaveBeenCalledTimes(4);
    // A backoff sleep between attempts, but not after the final failure: 3 waits.
    expect(sleep.waits).toEqual([1_000, 1_000, 1_000]);
    // The configured connect timeout is passed to every attempt.
    for (const call of post.mock.calls) {
      expect(call[2]).toBe(30_000);
    }
  });

  it('recovers on a later attempt: succeeds after transient connect failures', async () => {
    let attempt = 0;
    const post = vi.fn<Parameters<PostFn>, ReturnType<PostFn>>(async () => {
      attempt++;
      if (attempt < 3) throw new Error('ECONNREFUSED');
      return { status: 200 } as PostResult;
    });
    const sleep = fakeSleep();

    const outcome = await submitTelemetry('http://portal.example', 42, telemetry, {
      post,
      sleep,
      maxRetries: 3,
      backoffMs: 10,
    });

    expect(outcome).toEqual({ kind: 'success', status: 200, attempts: 3 });
    expect(post).toHaveBeenCalledTimes(3);
    // Two backoff waits before the third (successful) attempt.
    expect(sleep.waits).toEqual([10, 10]);
  });

  it('uses fake timers without waiting real time', async () => {
    vi.useFakeTimers();
    try {
      const post = vi.fn<Parameters<PostFn>, ReturnType<PostFn>>(async () => {
        throw new Error('ETIMEDOUT');
      });

      // Use the real setTimeout-based sleep (default) but drive it with fake
      // timers so no wall-clock time elapses.
      const promise = submitTelemetry('http://portal.example', 42, telemetry, {
        post,
        maxRetries: 3,
        backoffMs: 1_000,
      });

      // Advance through all backoff timers.
      await vi.runAllTimersAsync();
      const outcome = await promise;

      expect(outcome).toEqual({ kind: 'connect_failed', attempts: 4 });
      expect(post).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });
});
