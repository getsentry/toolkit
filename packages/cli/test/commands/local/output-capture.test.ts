/**
 * Tests for recording `sentry local run`'s app output as Sentry logs.
 */

import type { ChildProcess } from "node:child_process";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  CAPTURED_OUTPUT_SDK_NAME,
  CAPTURING_OUTPUT_ENV,
  cleanLine,
  createLineSplitter,
  createOutputCapture,
  FLUSH_INTERVAL_MS,
  logRepeatsLine,
  MAX_BATCH_BYTES,
  MAX_BATCH_LINES,
  MAX_PENDING_LINES,
  MAX_RECENT_LINES,
  normalizeForMatch,
  observeLogs,
  outputCaptureEnv,
  tailShowsEnvelope,
} from "../../../src/commands/local/output-capture.js";
import { logger } from "../../../src/lib/logger.js";

type LogItem = {
  timestamp: number;
  level: string;
  severity_number: number;
  body: string;
  attributes: Record<string, { value: unknown; type: string }>;
};

/** Parse an envelope `buildOutputEnvelope` wrote. */
function parseEnvelope(body: string): {
  header: Record<string, unknown>;
  itemHeader: Record<string, unknown>;
  items: LogItem[];
} {
  const [header = "", itemHeader = "", payload = ""] = body.split("\n");
  return {
    header: JSON.parse(header) as Record<string, unknown>,
    itemHeader: JSON.parse(itemHeader) as Record<string, unknown>,
    items: (JSON.parse(payload) as { items: LogItem[] }).items,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("createLineSplitter", () => {
  test("joins lines split across chunks, including multi-byte characters", () => {
    const lines: string[] = [];
    const splitter = createLineSplitter((line) => lines.push(line));
    const bytes = Buffer.from("héllo wörld\nsecond");
    // Cut inside the two-byte "é" and the two-byte "ö".
    splitter.push(bytes.subarray(0, 2));
    splitter.push(bytes.subarray(2, 9));
    splitter.push(bytes.subarray(9));
    expect(lines).toEqual(["héllo wörld"]);
    splitter.end();
    expect(lines).toEqual(["héllo wörld", "second"]);
  });

  test("splits a line longer than the limit, with or without a newline", () => {
    const lines: string[] = [];
    const splitter = createLineSplitter((line) => lines.push(line), 4);
    splitter.push("abcdefghij\nklmnopq");
    expect(lines).toEqual(["abcd", "efgh", "ij", "klmn"]);
    splitter.end();
    expect(lines).toEqual(["abcd", "efgh", "ij", "klmn", "opq"]);
  });
});

test("cleanLine keeps what the terminal shows, without escapes", () => {
  expect(cleanLine("\x1b[32mready\x1b[0m in 120ms  \r")).toBe("ready in 120ms");
  expect(cleanLine("progress 10%\rprogress 100%")).toBe("progress 100%");
});

describe("createOutputCapture", () => {
  test("sends lines as one log envelope with levels by stream", async () => {
    const sent: string[] = [];
    const capture = createOutputCapture({
      ingestUrl: "http://localhost:8969/stream",
      commandLine: "npm run dev",
      send: async (body) => {
        sent.push(body);
      },
      now: () => 1_750_000_000_500,
    });
    capture.record("stdout", "\x1b[1mServer ready\x1b[0m");
    capture.record("stdout", "   ");
    capture.record("stderr", "TypeError: boom");
    await capture.close();

    expect(sent).toHaveLength(1);
    const { header, itemHeader, items } = parseEnvelope(sent[0] ?? "");
    expect(header).toEqual({
      sdk: { name: CAPTURED_OUTPUT_SDK_NAME, version: expect.any(String) },
    });
    expect(itemHeader).toEqual({
      type: "log",
      item_count: 2,
      content_type: "application/vnd.sentry.items.log+json",
    });
    expect(items).toEqual([
      {
        timestamp: 1_750_000_000.5,
        level: "info",
        severity_number: 9,
        body: "Server ready",
        attributes: {
          "log.iostream": { value: "stdout", type: "string" },
          "process.command_line": { value: "npm run dev", type: "string" },
        },
      },
      expect.objectContaining({
        level: "error",
        severity_number: 17,
        body: "TypeError: boom",
        attributes: expect.objectContaining({
          "log.iostream": { value: "stderr", type: "string" },
        }),
      }),
    ]);
  });

  test("batches lines until the flush interval", async () => {
    vi.useFakeTimers();
    const send = vi.fn(async (_body: string) => {});
    const capture = createOutputCapture({
      ingestUrl: "http://localhost:8969/stream",
      commandLine: "app",
      send,
    });
    capture.record("stdout", "one");
    capture.record("stdout", "two");
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);
    expect(send).toHaveBeenCalledOnce();
    expect(parseEnvelope(send.mock.calls[0]?.[0] ?? "").items).toHaveLength(2);
    await capture.close();
  });

  test("sends a full batch right away, and the next once the previous request is done", async () => {
    vi.useFakeTimers();
    let release: () => void = () => {};
    const send = vi.fn(
      (_body: string) =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const capture = createOutputCapture({
      ingestUrl: "http://localhost:8969/stream",
      commandLine: "app",
      send,
    });
    for (let i = 0; i < MAX_BATCH_LINES * 2 + 1; i++) {
      capture.record("stdout", `line ${i}`);
    }
    expect(send).toHaveBeenCalledOnce();
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(2);
    release();
    // The one line left is a partial batch: it waits for the timer.
    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS - 1);
    expect(send).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(3);
    expect(
      send.mock.calls.map(([body]) => parseEnvelope(body).items.length),
    ).toEqual([MAX_BATCH_LINES, MAX_BATCH_LINES, 1]);
    release();
    await capture.close();
  });

  test("ends a batch early when its lines are long", async () => {
    const sent: string[] = [];
    const capture = createOutputCapture({
      ingestUrl: "http://localhost:8969/stream",
      commandLine: "app",
      send: async (body) => {
        sent.push(body);
      },
    });
    const total = 300;
    for (let i = 0; i < total; i++) {
      capture.record("stdout", `${i} ${"x".repeat(8000)}`);
    }
    await capture.close();
    const counts = sent.map((body) => parseEnvelope(body).items.length);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(total);
    expect(sent.length).toBeGreaterThan(1);
    for (const body of sent) {
      expect(Buffer.byteLength(body)).toBeLessThan(MAX_BATCH_BYTES);
    }
  });

  test("pauses the app's output instead of dropping lines when the receiver falls behind", async () => {
    let unblock: () => void = () => {};
    const blocked = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    const sent: string[] = [];
    const capture = createOutputCapture({
      ingestUrl: "http://localhost:8969/stream",
      commandLine: "app",
      send: async (body) => {
        sent.push(body);
        await blocked;
      },
    });
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    capture.attach({ pid: 42, stdout, stderr } as unknown as ChildProcess);
    const total = MAX_BATCH_LINES + MAX_PENDING_LINES + 2000;
    // Long enough to fill the pipe's buffer (64 KB) behind the held write.
    for (let i = 0; i < total; i++) {
      stdout.write(`line ${i} ${"x".repeat(60)}\n`);
    }
    stdout.write("after the pause\n");
    await new Promise((resolve) => setImmediate(resolve));

    // One request is out and the rest wait, so the pipe stays paused.
    expect(sent).toHaveLength(1);
    expect(stdout.isPaused()).toBe(true);

    unblock();
    stdout.end();
    stderr.end();
    await new Promise((resolve) => setImmediate(resolve));
    await capture.close();
    const bodies = sent.flatMap((body) =>
      parseEnvelope(body).items.map((item) => item.body),
    );
    expect(bodies).toHaveLength(total + 1);
    expect(bodies[0]).toMatch(/^line 0 x+$/);
    expect(bodies.at(-1)).toBe("after the pause");
  });

  test("sends one batch at a time when resumed output fills a batch", async () => {
    let active = 0;
    let maxActive = 0;
    const sent: string[] = [];
    const capture = createOutputCapture({
      ingestUrl: "http://localhost:8969/stream",
      commandLine: "app",
      send: async (body) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        sent.push(body);
        await new Promise((resolve) => setImmediate(resolve));
        active -= 1;
      },
    });
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    capture.attach({ pid: 42, stdout, stderr } as unknown as ChildProcess);
    // Enough output that releasing the paused pipe writes whole batches at once.
    const total = MAX_BATCH_LINES * 8;
    for (let i = 0; i < total; i++) {
      stdout.write(`line ${i} ${"x".repeat(60)}\n`);
    }
    stdout.end();
    stderr.end();
    await new Promise((resolve) => stdout.once("end", resolve));
    await capture.close();
    const bodies = sent.flatMap((body) =>
      parseEnvelope(body).items.map((item) => item.body),
    );
    expect(maxActive).toBe(1);
    expect(bodies).toHaveLength(total);
    expect(bodies.at(-1)).toMatch(new RegExp(`^line ${total - 1} `));
  });

  test("close stops once a request fails", async () => {
    const send = vi.fn(async (_body: string) => {
      throw new Error("connection refused");
    });
    const capture = createOutputCapture({
      ingestUrl: "http://localhost:8969/stream",
      commandLine: "app",
      send,
    });
    for (let i = 0; i < MAX_BATCH_LINES * 5; i++) {
      capture.record("stdout", `line ${i}`);
    }
    await capture.close();
    expect(send).toHaveBeenCalledOnce();
  });

  describe("observeLogs", () => {
    /** An envelope of log items with these bodies, from `sdk`. */
    const logEnvelope = (bodies: string[], sdk = "sentry.python") =>
      [
        { sdk: { name: sdk } },
        [[{ type: "log" }, { items: bodies.map((body) => ({ body })) }]],
      ] as const;

    /** Show one capture an envelope, as `local run` does. */
    const observe = (
      capture: ReturnType<typeof createOutputCapture>,
      envelope: Parameters<typeof observeLogs>[1],
    ) => observeLogs([capture], envelope, 0);

    /** The bodies a capture sends for `lines`, with `observeLogs` called between. */
    async function sentBodies(
      steps: ((capture: ReturnType<typeof createOutputCapture>) => void)[],
    ): Promise<string[]> {
      const sent: string[] = [];
      const capture = createOutputCapture({
        ingestUrl: "http://localhost:8969/stream",
        commandLine: "app",
        send: async (body) => {
          sent.push(body);
        },
      });
      for (const step of steps) {
        step(capture);
      }
      await capture.close();
      return sent.flatMap((body) =>
        parseEnvelope(body).items.map((item) => item.body),
      );
    }

    test("stops the capture once a log the app sent repeats one of its lines", async () => {
      const bodies = await sentBodies([
        (c) => c.record("stdout", "INFO:app:server started on 8000"),
        (c) => observe(c, logEnvelope(["server started on 8000"])),
        (c) => c.record("stdout", "INFO:app:request handled"),
      ]);
      // Lines already recorded are still sent; later ones aren't recorded.
      expect(bodies).toEqual(["INFO:app:server started on 8000"]);
    });

    test.each([
      [
        "a colored line with padded fields",
        "\x1b[32mINFO\x1b[0m   app:  server   started\ton 8000",
        "server started on 8000",
      ],
      [
        "a colored log body",
        "2026-12-18 12:00:00 [info] server started on 8000",
        "\x1b[1mserver started\x1b[22m on 8000\n",
      ],
      [
        "a logger prefix with control characters",
        "\x1b]0;my app\x07[app] \x00server started on 8000",
        "server started on 8000",
      ],
    ])("matches %s", async (_name, line, body) => {
      const bodies = await sentBodies([
        (c) => c.record("stdout", line),
        (c) => observe(c, logEnvelope([body])),
        (c) => c.record("stdout", "INFO:app:request handled"),
      ]);
      expect(bodies).toHaveLength(1);
    });

    test.each([
      ["a log that repeats no line", logEnvelope(["something else entirely"])],
      ["a short log", logEnvelope(["started"])],
      [
        "captured output, such as a nested run's",
        logEnvelope(["server started on 8000"], CAPTURED_OUTPUT_SDK_NAME),
      ],
      [
        "an item that isn't a log",
        [
          { sdk: { name: "sentry.python" } },
          [[{ type: "event" }, { message: "server started on 8000" }]],
        ] as const,
      ],
    ])("keeps capturing after %s", async (_name, envelope) => {
      const bodies = await sentBodies([
        (c) => c.record("stdout", "server started on 8000"),
        (c) => observe(c, envelope),
        (c) => c.record("stdout", "next line"),
      ]);
      expect(bodies).toEqual(["server started on 8000", "next line"]);
    });

    /** Two captures, as in a run of two apps, with lines at given seconds. */
    function twoApps() {
      let time = 0;
      const make = () =>
        createOutputCapture({
          ingestUrl: "http://localhost:8969/stream",
          commandLine: "app",
          send: async () => {},
          now: () => time * 1000,
        });
      const at = (seconds: number) => {
        time = seconds;
      };
      return { web: make(), worker: make(), at };
    }

    test("stops only the app whose repeated line is closest in time to the log", async () => {
      const { web, worker, at } = twoApps();
      at(100);
      web.record("stdout", "listening on port 3000");
      at(160);
      worker.record("stdout", "INFO listening on port 3000");
      observeLogs(
        [web, worker],
        [
          { sdk: { name: "sentry.python" } },
          [
            [
              { type: "log" },
              {
                items: [{ body: "listening on port 3000", timestamp: 160.01 }],
              },
            ],
          ],
        ],
        0,
      );
      const log = { body: "listening on port 3000", timestamp: 160 };
      expect(worker.repeatDistance(log)).toBeUndefined();
      expect(web.repeatDistance(log)).toBe(60);
      await Promise.all([web.close(), worker.close()]);
    });

    test.each([
      ["an ISO 8601 string", "1970-01-01T00:02:40.010000Z"],
      ["a decimal string", "160.01"],
    ])("reads a log time sent as %s", async (_name, timestamp) => {
      const { web, worker, at } = twoApps();
      at(100);
      web.record("stdout", "listening on port 3000");
      at(160);
      worker.record("stdout", "INFO listening on port 3000");
      observeLogs(
        [web, worker],
        [
          { sdk: { name: "sentry.python" } },
          [
            [
              { type: "log" },
              { items: [{ body: "listening on port 3000", timestamp }] },
            ],
          ],
        ],
        0,
      );
      const log = { body: "listening on port 3000", timestamp: 160 };
      expect(worker.repeatDistance(log)).toBeUndefined();
      expect(web.repeatDistance(log)).toBe(60);
      await Promise.all([web.close(), worker.close()]);
    });

    test("ignores logs the receiver took before the run started", async () => {
      const bodies = await sentBodies([
        (c) => c.record("stdout", "server started on 8000"),
        (c) =>
          observeLogs(
            [c],
            [
              {
                sdk: { name: "sentry.python" },
                // A UUIDv7 from 1 ms after the epoch.
                __spotlight_envelope_id: "00000000-0001-7000-8000-000000000000",
              },
              [
                [
                  { type: "log" },
                  { items: [{ body: "server started on 8000" }] },
                ],
              ],
            ],
            Date.now(),
          ),
        (c) => c.record("stdout", "next line"),
      ]);
      expect(bodies).toEqual(["server started on 8000", "next line"]);
    });

    test("a log without a time stops the app that repeated it", async () => {
      const { web, worker } = twoApps();
      web.record("stdout", "web is ready to serve");
      worker.record("stdout", "worker polling queue");
      observeLogs([web, worker], logEnvelope(["worker polling queue"]), 0);
      expect(
        worker.repeatDistance({
          body: "worker polling queue",
          timestamp: undefined,
        }),
      ).toBeUndefined();
      expect(
        web.repeatDistance({
          body: "web is ready to serve",
          timestamp: undefined,
        }),
      ).toBe(0);
      await Promise.all([web.close(), worker.close()]);
    });

    test("compares logs with the latest lines only", async () => {
      vi.spyOn(logger, "warn").mockImplementation(() => {});
      const bodies = await sentBodies([
        (c) => c.record("stdout", "the very first line"),
        (c) => {
          for (let i = 0; i < MAX_RECENT_LINES; i++) {
            c.record("stdout", `filler ${i}`);
          }
        },
        (c) => observe(c, logEnvelope(["the very first line"])),
        (c) => c.record("stdout", "still captured"),
      ]);
      expect(bodies.at(-1)).toBe("still captured");
    });
  });
});

test("normalizeForMatch removes escapes and control characters and collapses whitespace", () => {
  expect(
    normalizeForMatch(
      "\x1b[31m  ERROR\x1b[0m\t\x1b]8;;http://x\x07link\x1b]8;;\x07  \r\n",
    ),
  ).toBe("ERROR link");
  expect(normalizeForMatch("a\u0000b\u0085c")).toBe("a b c");
});

test("logRepeatsLine finds the log in the line, from 8 characters on", () => {
  expect(logRepeatsLine("hello world", "[12:00] hello world")).toBe(true);
  expect(logRepeatsLine("hello world", "hello there")).toBe(false);
  expect(logRepeatsLine("hello", "hello world")).toBe(false);
});

test("outputCaptureEnv keeps the user's settings and colors only a terminal", () => {
  expect(outputCaptureEnv({}, true)).toEqual({
    [CAPTURING_OUTPUT_ENV]: "1",
    PYTHONUNBUFFERED: "1",
    FORCE_COLOR: "1",
  });
  expect(
    outputCaptureEnv({ PYTHONUNBUFFERED: "0", NO_COLOR: "1" }, true),
  ).toEqual({
    [CAPTURING_OUTPUT_ENV]: "1",
  });
  expect(outputCaptureEnv({}, false)).not.toHaveProperty("FORCE_COLOR");
});

describe("tailShowsEnvelope", () => {
  const captured = { sdk: { name: CAPTURED_OUTPUT_SDK_NAME } };

  afterEach(() => {
    delete process.env[CAPTURING_OUTPUT_ENV];
  });

  test("shows captured output only in a JSON tail outside a capturing run", () => {
    expect(
      tailShowsEnvelope({ sdk: { name: "sentry.javascript.node" } }, false),
    ).toBe(true);
    expect(tailShowsEnvelope(captured, false)).toBe(false);
    expect(tailShowsEnvelope(captured, true)).toBe(true);
    process.env[CAPTURING_OUTPUT_ENV] = "1";
    expect(tailShowsEnvelope(captured, true)).toBe(false);
  });
});
