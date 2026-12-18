/**
 * Tests for recording `sentry local run`'s app output as Sentry logs.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import {
  CAPTURED_OUTPUT_SDK_NAME,
  CAPTURING_OUTPUT_ENV,
  cleanLine,
  createLineSplitter,
  createOutputCapture,
  FLUSH_INTERVAL_MS,
  logRepeatsLine,
  MAX_BATCH_LINES,
  MAX_PENDING_LINES,
  MAX_RECENT_LINES,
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

  test("sends a full batch on the timer, not right away", async () => {
    vi.useFakeTimers();
    const send = vi.fn(async (_body: string) => {});
    const capture = createOutputCapture({
      ingestUrl: "http://localhost:8969/stream",
      commandLine: "app",
      send,
    });
    for (let i = 0; i < MAX_BATCH_LINES * 2; i++) {
      capture.record("stdout", `line ${i}`);
    }
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);
    expect(send).toHaveBeenCalledOnce();
    await capture.close();
  });

  test("keeps the newest lines when the receiver falls behind", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    let release: () => void = () => {};
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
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
    // Only the timer sends, so a burst overflows the queue before anything goes out.
    const total = MAX_BATCH_LINES + MAX_PENDING_LINES + MAX_BATCH_LINES;
    for (let i = 0; i < total; i++) {
      capture.record("stdout", `line ${i}`);
    }
    release();
    await capture.close();

    const bodies = sent.flatMap((body) =>
      parseEnvelope(body).items.map((item) => item.body),
    );
    expect(bodies).toHaveLength(MAX_PENDING_LINES);
    expect(bodies.at(-1)).toBe(`line ${total - 1}`);
    expect(bodies).not.toContain(`line ${MAX_BATCH_LINES}`);
    expect(warn).toHaveBeenCalledOnce();
  });

  describe("observe", () => {
    /** An envelope of log items with these bodies, from `sdk`. */
    const logEnvelope = (bodies: string[], sdk = "sentry.python") =>
      [
        { sdk: { name: sdk } },
        [[{ type: "log" }, { items: bodies.map((body) => ({ body })) }]],
      ] as const;

    /** The bodies a capture sends for `lines`, with `observe` called between. */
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
        (c) => c.observe(logEnvelope(["server started on 8000"])),
        (c) => c.record("stdout", "INFO:app:request handled"),
      ]);
      // Lines already recorded are still sent; later ones aren't recorded.
      expect(bodies).toEqual(["INFO:app:server started on 8000"]);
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
        (c) => c.observe(envelope),
        (c) => c.record("stdout", "next line"),
      ]);
      expect(bodies).toEqual(["server started on 8000", "next line"]);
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
        (c) => c.observe(logEnvelope(["the very first line"])),
        (c) => c.record("stdout", "still captured"),
      ]);
      expect(bodies.at(-1)).toBe("still captured");
    });
  });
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
