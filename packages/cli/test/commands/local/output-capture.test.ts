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
  MAX_BATCH_LINES,
  MAX_PENDING_LINES,
  outputCaptureEnv,
  prefixLines,
  tailShowsEnvelope,
} from "../../../src/commands/local/output-capture.js";
import { PassThrough } from "node:stream";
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

  test("keeps blank lines, but not the empty rest of a long line", () => {
    const lines: string[] = [];
    const splitter = createLineSplitter((line) => lines.push(line), 4);
    splitter.push("one\n\nabcd\n\n");
    expect(lines).toEqual(["one", "", "abcd", ""]);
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
      name: "web",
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
          "service.name": { value: "web", type: "string" },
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
      name: "1",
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
      name: "1",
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
      name: "1",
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

describe("prefixLines", () => {
  test("puts the prefix before every line, also one split across chunks", async () => {
    const destination = new PassThrough();
    const lines: string[] = [];
    destination.on("data", (chunk: Buffer) => lines.push(chunk.toString()));
    const prefixed = prefixLines(destination, "api | ");
    prefixed.write("ready on");
    prefixed.write(" 3000\nGET /");
    await new Promise<void>((resolve) => prefixed.end("health\n", resolve));
    expect(lines.join("")).toBe("api | ready on 3000\napi | GET /health\n");
  });
});
