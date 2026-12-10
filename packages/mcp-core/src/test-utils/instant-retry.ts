/**
 * Vitest setup file: the API client still retries in tests, but its fallback
 * backoff waits 0ms instead of 250ms, then 500ms.
 *
 * Every test that answers a request with a 5xx or a network error would
 * otherwise sleep through both retries, about 0.6s each. A wait the server
 * asks for (`Retry-After`, the rate-limit reset) is still honored, so the
 * rate-limit tests keep checking it.
 */
import { vi } from "vitest";

vi.mock("@sentry/toolkit-core/sentry-retry", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@sentry/toolkit-core/sentry-retry")>();
  const sentryRetry: typeof actual.sentryRetry = (options) =>
    actual.sentryRetry({
      ...options,
      policy: { ...options.policy, baseDelayMs: 0 },
    });
  return { ...actual, sentryRetry };
});
