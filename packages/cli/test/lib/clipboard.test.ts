import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const { mockSpawn, mockWhichSync, mockLogDebug, mockLogSuccess } = vi.hoisted(
  () => ({
    mockSpawn: vi.fn(),
    mockWhichSync: vi.fn(),
    mockLogDebug: vi.fn(),
    mockLogSuccess: vi.fn(),
  }),
);

vi.mock("node:child_process", () => ({
  spawn: mockSpawn,
}));

vi.mock("../../src/lib/which.js", () => ({
  whichSync: mockWhichSync,
}));

vi.mock("../../src/lib/logger.js", () => ({
  logger: {
    withTag: () => ({
      debug: mockLogDebug,
      success: mockLogSuccess,
    }),
  },
}));

import {
  copyToClipboard,
  setupCopyKeyListener,
} from "../../src/lib/clipboard.js";

class FakeStdin extends EventEmitter {
  written = "";
  end(chunk?: string): void {
    if (chunk !== undefined) {
      this.written += chunk;
    }
  }
}

class FakeChildProcess extends EventEmitter {
  stdin = new FakeStdin();
}

class FakeTtyStdin extends EventEmitter {
  isTTY: boolean;
  setRawMode = vi.fn();
  resume = vi.fn();
  pause = vi.fn();

  constructor(isTTY: boolean) {
    super();
    this.isTTY = isTTY;
  }
}

describe("copyToClipboard", () => {
  beforeEach(() => {
    mockSpawn.mockReset();
    mockWhichSync.mockReset();
    mockLogDebug.mockReset();
    mockLogSuccess.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("returns false without spawning when no clipboard command is found", async () => {
    mockWhichSync.mockReturnValue(null);

    await expect(copyToClipboard("hello")).resolves.toBe(false);
    expect(mockSpawn).not.toHaveBeenCalled();
  });

  test("writes text to stdin and returns true on exit code 0", async () => {
    mockWhichSync.mockReturnValue("/usr/bin/pbcopy");
    const proc = new FakeChildProcess();
    mockSpawn.mockReturnValue(proc);

    const pending = copyToClipboard("sentry-token");
    proc.emit("close", 0);

    await expect(pending).resolves.toBe(true);
    expect(proc.stdin.written).toBe("sentry-token");
  });

  test("handles stdin EPIPE errors without throwing uncaught exceptions", async () => {
    mockWhichSync.mockReturnValue("/usr/bin/xclip");
    const proc = new FakeChildProcess();
    proc.stdin.end = () => {
      proc.stdin.emit(
        "error",
        Object.assign(new Error("write EPIPE"), { code: "EPIPE" }),
      );
    };
    mockSpawn.mockReturnValue(proc);

    const pending = copyToClipboard("payload");
    proc.emit("close", 1);

    await expect(pending).resolves.toBe(false);
    expect(mockLogDebug).toHaveBeenCalledWith(
      expect.stringContaining("Clipboard stdin write failed"),
      expect.objectContaining({ code: "EPIPE" }),
    );
  });

  test("returns false and logs when child process emits error or spawn throws", async () => {
    mockWhichSync.mockReturnValue("/usr/bin/pbcopy");
    const proc = new FakeChildProcess();
    mockSpawn.mockReturnValue(proc);

    const pending = copyToClipboard("payload");
    proc.emit("error", new Error("ENOENT"));

    await expect(pending).resolves.toBe(false);
    expect(mockLogDebug).toHaveBeenCalledWith(
      expect.stringContaining("Clipboard command"),
      expect.any(Error),
    );

    mockSpawn.mockImplementation(() => {
      throw new Error("spawn EACCES");
    });

    await expect(copyToClipboard("payload")).resolves.toBe(false);
    expect(mockLogDebug).toHaveBeenCalledWith(
      expect.stringContaining("Failed to spawn clipboard command"),
      expect.any(Error),
    );
  });
});

describe("setupCopyKeyListener", () => {
  beforeEach(() => {
    mockSpawn.mockReset();
    mockWhichSync.mockReset();
    mockLogDebug.mockReset();
    mockLogSuccess.mockReset();
  });

  test("returns a no-op cleanup when stdin is not a TTY", () => {
    const fakeStdin = new FakeTtyStdin(false);
    const cleanup = setupCopyKeyListener(
      fakeStdin as unknown as NodeJS.ReadStream,
      () => "abc",
    );

    expect(fakeStdin.setRawMode).not.toHaveBeenCalled();
    expect(fakeStdin.resume).not.toHaveBeenCalled();
    cleanup();
    expect(fakeStdin.pause).not.toHaveBeenCalled();
  });

  test("copies on 'c' keypress, suppresses late success after cleanup, and catches getText throws", async () => {
    mockWhichSync.mockReturnValue("/usr/bin/pbcopy");
    const proc1 = new FakeChildProcess();
    const proc2 = new FakeChildProcess();
    mockSpawn.mockReturnValueOnce(proc1).mockReturnValueOnce(proc2);

    const fakeStdin = new FakeTtyStdin(true);
    let shouldThrow = false;
    const cleanup = setupCopyKeyListener(
      fakeStdin as unknown as NodeJS.ReadStream,
      () => {
        if (shouldThrow) {
          throw new Error("getter failed");
        }
        return "copied-value";
      },
    );

    expect(fakeStdin.setRawMode).toHaveBeenCalledWith(true);
    expect(fakeStdin.resume).toHaveBeenCalledTimes(1);

    // First keypress succeeds while active
    fakeStdin.emit("data", Buffer.from("c"));
    proc1.emit("close", 0);
    await new Promise((r) => setImmediate(r));
    expect(mockLogSuccess).toHaveBeenCalledWith("Copied!");

    // Throwing getText must be caught instead of causing an unhandled rejection
    shouldThrow = true;
    fakeStdin.emit("data", Buffer.from("C"));
    await new Promise((r) => setImmediate(r));
    expect(mockLogDebug).toHaveBeenCalledWith(
      "Failed to copy text on keypress:",
      expect.any(Error),
    );

    // Second keypress completes after cleanup: no late "Copied!" log
    shouldThrow = false;
    mockLogSuccess.mockClear();
    fakeStdin.emit("data", Buffer.from("c"));
    cleanup();
    proc2.emit("close", 0);
    await new Promise((r) => setImmediate(r));

    expect(mockLogSuccess).not.toHaveBeenCalled();
    expect(fakeStdin.setRawMode).toHaveBeenLastCalledWith(false);
    expect(fakeStdin.pause).toHaveBeenCalledTimes(1);
  });
});
