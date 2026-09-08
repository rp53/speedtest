/**
 * Telemetry_Agent submission with connect-timeout + retry (Task 16.3).
 *
 * The "submit" half of the downloadable agent. It POSTs the collected
 * telemetry (see `./collectors.ts`) to the Telemetry_Service intake endpoint
 * `POST /api/agent/telemetry` against an existing `test_result_id`
 * (design.md "5. Agent Intake API", Req 6.3).
 *
 * Retry semantics (Req 6.7): if the agent cannot connect to the service within
 * 30 seconds, it retries the submission up to 3 times and, upon exhausting the
 * retries, reports the submission failure to the operator. That is 1 initial
 * attempt + up to 3 retries = at most 4 attempts total.
 *
 * A *connect failure* (timeout / network error) is what triggers a retry. A
 * definitive HTTP response — including `404 test_result_not_found` — is NOT a
 * connect failure: the service was reached, so there is nothing to retry, and
 * the outcome (success or a server-side rejection) is returned immediately.
 *
 * Testability seams (all injected via {@link SubmitDeps}):
 *  - `post`   — the HTTP client. A fake lets tests drive successes, 404s, and
 *               connect failures without real network I/O.
 *  - `sleep`  — the inter-attempt backoff wait. A fake (or fake timers) makes
 *               tests instant instead of waiting real seconds.
 *  - `timeoutMs` / `maxRetries` — overridable so tests do not wait the real
 *               30s and can assert the exact attempt count.
 *
 * Requirements: 6.3, 6.6, 6.7
 */

import type { CollectedTelemetry } from './collectors.js';

/** Default per-attempt connect timeout: 30 seconds (Req 6.7). */
export const DEFAULT_TIMEOUT_MS = 30_000;

/** Default number of retries after the initial attempt: 3 (Req 6.7). */
export const DEFAULT_MAX_RETRIES = 3;

/** Default backoff between attempts, in ms. Kept small; overridable in tests. */
export const DEFAULT_BACKOFF_MS = 1_000;

/**
 * The outcome of a single HTTP POST attempt made by the injected {@link PostFn}.
 *
 * The client resolves with a `PostResult` for any definitive HTTP response
 * (the service was reached) and *rejects* only for a connect failure — a
 * timeout or a transport error where no response arrived. Modeling it this way
 * means the retry loop's only job is to `catch` and decide whether to retry.
 */
export interface PostResult {
  /** HTTP status code returned by the intake endpoint. */
  status: number;
  /** Parsed JSON response body, when present. */
  body?: unknown;
}

/**
 * The injectable HTTP client. Given the target URL and the JSON payload plus a
 * connect timeout, resolves with the {@link PostResult} on any HTTP response,
 * or rejects on a connect failure (timeout / transport error).
 */
export type PostFn = (
  url: string,
  payload: AgentSubmissionPayload,
  timeoutMs: number,
) => Promise<PostResult>;

/** An injectable sleep used for backoff between attempts. */
export type SleepFn = (ms: number) => Promise<void>;

/** The JSON body POSTed to the intake endpoint (design.md component 5). */
export interface AgentSubmissionPayload {
  test_result_id: number;
  ssid: string;
  network_info: string;
  os_info: string;
}

/** Dependencies injected into {@link submitTelemetry}. */
export interface SubmitDeps {
  /** HTTP client (real fetch-based client in production; fake in tests). */
  post: PostFn;
  /** Backoff sleep; defaults to a real `setTimeout`-based sleep. */
  sleep?: SleepFn;
  /** Per-attempt connect timeout in ms; defaults to {@link DEFAULT_TIMEOUT_MS}. */
  timeoutMs?: number;
  /** Retries after the first attempt; defaults to {@link DEFAULT_MAX_RETRIES}. */
  maxRetries?: number;
  /** Backoff between attempts in ms; defaults to {@link DEFAULT_BACKOFF_MS}. */
  backoffMs?: number;
}

/**
 * The result of a full submit-with-retry run, returned to the caller (the CLI,
 * which turns it into an operator-facing message).
 */
export type SubmitOutcome =
  | {
      /** The service accepted the telemetry (HTTP 200) (Req 6.4). */
      kind: 'success';
      status: number;
      attempts: number;
    }
  | {
      /**
       * The service was reached but rejected the submission with a definitive
       * HTTP status (e.g. 404 test_result_not_found, or a 4xx/5xx). Not a
       * connect failure, so it was not retried.
       */
      kind: 'rejected';
      status: number;
      body: unknown;
      attempts: number;
    }
  | {
      /**
       * Every attempt failed to connect within the timeout. The retries are
       * exhausted and the failure must be reported to the operator (Req 6.7).
       */
      kind: 'connect_failed';
      attempts: number;
    };

/**
 * Build the intake URL from a base URL, tolerating a trailing slash. E.g.
 * `http://portal.example` -> `http://portal.example/api/agent/telemetry`.
 */
export function intakeUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  return `${trimmed}/api/agent/telemetry`;
}

/**
 * A real `setTimeout`-based sleep. Used as the default backoff when the caller
 * does not inject one; tests inject a fake so they never wait real time.
 */
export function realSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Submit collected telemetry to the intake endpoint with connect-timeout and
 * retry (Req 6.3, 6.7).
 *
 * Attempt loop:
 *  - Make 1 initial attempt, then up to `maxRetries` more (default 3) — at most
 *    4 attempts total (Req 6.7).
 *  - On a *connect failure* (the injected `post` rejects — timeout / transport
 *    error), wait `backoffMs` (via the injected `sleep`) and retry, until the
 *    retries are exhausted, then return `{ kind: 'connect_failed' }` so the CLI
 *    can report the failure to the operator (Req 6.7).
 *  - On any HTTP response, stop immediately: `200` -> `success` (Req 6.4);
 *    anything else (e.g. `404 test_result_not_found` — Req 6.5) -> `rejected`.
 *    A definitive response means the service was reached, so it is never
 *    retried.
 *
 * The function does not throw; the outcome is always returned as a
 * {@link SubmitOutcome}.
 *
 * @param baseUrl - The portal base URL; the intake path is appended.
 * @param testResultId - The Test_Result id to associate the telemetry with (Req 6.3).
 * @param telemetry - The collected fields (empty strings allowed — Req 6.6).
 * @param deps - Injected HTTP client, sleep, timeout, retry count, backoff.
 */
export async function submitTelemetry(
  baseUrl: string,
  testResultId: number,
  telemetry: CollectedTelemetry,
  deps: SubmitDeps,
): Promise<SubmitOutcome> {
  const {
    post,
    sleep = realSleep,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxRetries = DEFAULT_MAX_RETRIES,
    backoffMs = DEFAULT_BACKOFF_MS,
  } = deps;

  const url = intakeUrl(baseUrl);
  const payload: AgentSubmissionPayload = {
    test_result_id: testResultId,
    ssid: telemetry.ssid,
    network_info: telemetry.network_info,
    os_info: telemetry.os_info,
  };

  const totalAttempts = maxRetries + 1;
  let attempts = 0;

  for (let attempt = 1; attempt <= totalAttempts; attempt++) {
    attempts = attempt;
    try {
      const res = await post(url, payload, timeoutMs);
      // The service responded — success or a definitive rejection. Either way
      // we do NOT retry (only connect failures are retryable — Req 6.7).
      if (res.status === 200) {
        return { kind: 'success', status: res.status, attempts };
      }
      return { kind: 'rejected', status: res.status, body: res.body, attempts };
    } catch {
      // Connect failure (timeout / transport error). Retry if attempts remain,
      // otherwise fall through to report exhaustion (Req 6.7).
      if (attempt < totalAttempts) {
        await sleep(backoffMs);
        continue;
      }
    }
  }

  return { kind: 'connect_failed', attempts };
}

/**
 * A production {@link PostFn} built on `fetch` (Node >= 20) with an
 * `AbortController`-based connect timeout.
 *
 * Resolves with the {@link PostResult} for any HTTP response (parsing the JSON
 * body best-effort), and rejects on abort/timeout or transport error so the
 * retry loop treats it as a connect failure (Req 6.7). Kept out of the pure
 * retry logic so tests can inject a fake instead.
 */
export function createFetchPost(fetchImpl: typeof fetch = fetch): PostFn {
  return async (url, payload, timeoutMs) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        body = undefined;
      }
      return { status: res.status, body };
    } finally {
      clearTimeout(timer);
    }
  };
}
