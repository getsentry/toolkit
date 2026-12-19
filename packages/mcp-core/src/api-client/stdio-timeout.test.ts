import { ApiTimeoutError } from "@sentry/api/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatErrorForUser } from "../internal/error-handling";
import { apiServiceFromContext } from "../internal/tool-helpers/api";

function abortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new Error(String(reason));
}

describe("stdio API request deadlines", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function stdioApi(signal?: AbortSignal) {
    return apiServiceFromContext({
      accessToken: "test-token",
      constraints: {},
      transport: "stdio",
      ...(signal && { signal }),
    });
  }

  it.each(["headers", "body"] as const)(
    "fails once when Sentry stalls before completing the %s",
    async (phase) => {
      const fetchMock = vi.fn(
        (_input: Request | string | URL, init?: RequestInit) => {
          const signal = init?.signal;
          if (phase === "headers") {
            return new Promise<Response>((_, reject) => {
              signal?.addEventListener(
                "abort",
                () => reject(abortError(signal)),
                {
                  once: true,
                },
              );
            });
          }
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("["));
              signal?.addEventListener(
                "abort",
                () => controller.error(signal.reason),
                {
                  once: true,
                },
              );
            },
          });
          return Promise.resolve(
            new Response(body, {
              headers: { "Content-Type": "application/json" },
            }),
          );
        },
      );
      vi.stubGlobal("fetch", fetchMock);
      const error = stdioApi()
        .listOrganizations()
        .catch((caught: unknown) => caught);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await error).toHaveProperty("cause", expect.any(ApiTimeoutError));
      expect(await formatErrorForUser(await error)).toContain(
        "Sentry did not finish responding within 30 seconds.",
      );
      expect(fetchMock).toHaveBeenCalledOnce();
    },
  );

  it("preserves the caller's cancellation reason", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn(
      (_input: Request | string | URL, init?: RequestInit) =>
        new Promise<Response>((_, reject) => {
          const signal = init?.signal;
          signal?.addEventListener("abort", () => reject(abortError(signal)), {
            once: true,
          });
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const call = stdioApi(controller.signal).listOrganizations();
    const reason = new Error("MCP call cancelled");
    const failure = expect(call).rejects.toBe(reason);
    await vi.advanceTimersByTimeAsync(1);
    controller.abort(reason);
    await failure;
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
