import { afterEach, describe, expect, test, vi } from "vitest";
import { RateLimitError } from "../../src/lib/errors.js";
import {
  abortableSleep,
  parsePollInterval,
  poll,
  withProgress,
} from "../../src/lib/polling.js";

const originalIsTTY = process.stdout.isTTY;

function createDeferred<T>() {
  let resolve: (value: T) => void;
  let reject: (reason?: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });

  return { promise, reject: reject!, resolve: resolve! };
}

function enableInteractiveOutput() {
  Object.defineProperty(process.stdout, "isTTY", {
    configurable: true,
    value: true,
  });
  vi.stubEnv("SENTRY_PLAIN_OUTPUT", "0");
  return vi.spyOn(process.stdout, "write").mockReturnValue(true);
}

afterEach(() => {
  vi.clearAllTimers();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  Object.defineProperty(process.stdout, "isTTY", {
    configurable: true,
    value: originalIsTTY,
  });
  vi.restoreAllMocks();
});

describe("poll", () => {
  test("shows nothing without getProgressMessage", async () => {
    vi.useFakeTimers();
    const stdoutWrite = enableInteractiveOutput();
    const states = [false, true];
    const result = poll({
      fetchState: async () => states.shift() ?? null,
      shouldStop: (ready) => ready,
      pollIntervalMs: 1000,
    });
    await vi.advanceTimersByTimeAsync(1000);
    await expect(result).resolves.toBe(true);
    expect(stdoutWrite).not.toHaveBeenCalled();
  });

  test("onError keeps polling, and waits as long as a 429 asks", async () => {
    vi.useFakeTimers();
    const fetchState = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockRejectedValueOnce(new RateLimitError("/x/", 5000))
      .mockResolvedValue("done");
    const onError = vi.fn<(error: unknown) => void>();
    const result = poll({
      fetchState,
      onError,
      shouldStop: () => true,
      pollIntervalMs: 1000,
    });

    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchState).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(4999);
    expect(fetchState).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBe("done");
    expect(onError).toHaveBeenCalledTimes(2);
  });

  test("ends at the timeout, whatever a 429 asks or the clock says", async () => {
    vi.useFakeTimers();
    const fetchState = vi
      .fn<() => Promise<null>>()
      .mockResolvedValueOnce(null)
      .mockRejectedValue(new RateLimitError("/x/", 60_000));
    const result = poll({
      fetchState,
      onError: () => {},
      shouldStop: () => true,
      pollIntervalMs: 1000,
      timeoutMs: 5000,
      timeoutMessage: "too long",
    });
    const rejected = expect(result).rejects.toThrow("too long");

    vi.setSystemTime(Date.now() + 3_600_000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchState).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(4000);
    await rejected;
  });

  test("an error stops the polling when onError is missing or throws", async () => {
    const fetchState = async () => {
      throw new Error("offline");
    };
    await expect(poll({ fetchState, shouldStop: () => true })).rejects.toThrow(
      "offline",
    );
    await expect(
      poll({
        fetchState,
        shouldStop: () => true,
        onError: () => {
          throw new Error("gave up");
        },
      }),
    ).rejects.toThrow("gave up");
  });
});

describe("withProgress", () => {
  test("rotates progress messages until an interactive operation resolves", async () => {
    vi.useFakeTimers();
    const stdoutWrite = enableInteractiveOutput();
    const deferred = createDeferred<string>();
    const operation = withProgress(
      {
        message: "Searching Sentry docs…",
        rotatingMessages: ["Finding the relevant bits…"],
        rotationIntervalMs: 4000,
      },
      async () => await deferred.promise,
    );

    await vi.advanceTimersByTimeAsync(4000);

    expect(stdoutWrite.mock.calls.flat().join("")).toContain(
      "Finding the relevant bits…",
    );

    deferred.resolve("done");
    await expect(operation).resolves.toBe("done");

    const writesAfterCompletion = stdoutWrite.mock.calls.length;
    await vi.advanceTimersByTimeAsync(8000);
    expect(stdoutWrite).toHaveBeenCalledTimes(writesAfterCompletion);
  });

  test("stops rotating progress messages when an interactive operation rejects", async () => {
    vi.useFakeTimers();
    const stdoutWrite = enableInteractiveOutput();
    const deferred = createDeferred<never>();
    const operation = withProgress(
      {
        message: "Searching Sentry docs…",
        rotatingMessages: ["It’s getting there…"],
        rotationIntervalMs: 4000,
      },
      async () => await deferred.promise,
    );

    await vi.advanceTimersByTimeAsync(4000);
    expect(stdoutWrite.mock.calls.flat().join("")).toContain(
      "It’s getting there…",
    );

    deferred.reject(new Error("docs unavailable"));
    await expect(operation).rejects.toThrow("docs unavailable");

    const writesAfterRejection = stdoutWrite.mock.calls.length;
    await vi.advanceTimersByTimeAsync(8000);
    expect(stdoutWrite).toHaveBeenCalledTimes(writesAfterRejection);
  });

  test("keeps JSON output free of progress messages", async () => {
    const stdoutWrite = enableInteractiveOutput();

    await expect(
      withProgress(
        {
          json: true,
          message: "Searching Sentry docs…",
          rotatingMessages: ["It’s getting there…"],
          rotationIntervalMs: 4000,
        },
        async () => "done",
      ),
    ).resolves.toBe("done");

    expect(stdoutWrite).not.toHaveBeenCalled();
  });

  test("keeps plain output free of progress messages", async () => {
    Object.defineProperty(process.stdout, "isTTY", {
      configurable: true,
      value: true,
    });
    vi.stubEnv("SENTRY_PLAIN_OUTPUT", "1");
    const stdoutWrite = vi.spyOn(process.stdout, "write").mockReturnValue(true);

    await expect(
      withProgress(
        {
          message: "Searching Sentry docs…",
          rotatingMessages: ["It’s getting there…"],
          rotationIntervalMs: 4000,
        },
        async () => "done",
      ),
    ).resolves.toBe("done");

    expect(stdoutWrite).not.toHaveBeenCalled();
  });

  test("keeps forced-rich piped output free of interactive-only progress", async () => {
    Object.defineProperty(process.stdout, "isTTY", {
      configurable: true,
      value: false,
    });
    vi.stubEnv("SENTRY_PLAIN_OUTPUT", "0");
    const stdoutWrite = vi.spyOn(process.stdout, "write").mockReturnValue(true);

    await expect(
      withProgress(
        {
          interactiveOnly: true,
          message: "Searching Sentry docs…",
          rotatingMessages: ["It’s getting there…"],
          rotationIntervalMs: 4000,
        },
        async () => "done",
      ),
    ).resolves.toBe("done");

    expect(stdoutWrite).not.toHaveBeenCalled();
  });
});

describe("parsePollInterval", () => {
  test("accepts whole seconds at or above the minimum", () => {
    expect(parsePollInterval("5", { flag: "--interval" })).toBe(5);
    expect(parsePollInterval("10", { flag: "--refresh", min: 10 })).toBe(10);
  });

  test("rejects fractions, junk, and values below the minimum", () => {
    for (const value of ["0", "1.5", "5s", "", "-3"]) {
      expect(() => parsePollInterval(value, { flag: "--interval" })).toThrow(
        "--interval must be a whole number of seconds, at least 1",
      );
    }
    expect(() =>
      parsePollInterval("9", { flag: "--refresh", min: 10 }),
    ).toThrow("--refresh must be a whole number of seconds, at least 10");
  });
});

describe("abortableSleep", () => {
  test("resolves at once when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(abortableSleep(60_000, controller.signal)).resolves.toBe(
      undefined,
    );
  });

  test("resolves early when the signal aborts mid-sleep", async () => {
    const controller = new AbortController();
    const sleeping = abortableSleep(60_000, controller.signal);
    controller.abort();
    await expect(sleeping).resolves.toBe(undefined);
  });
});
