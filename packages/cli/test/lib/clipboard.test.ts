import { EventEmitter } from "node:events";
import { afterEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  whichSync: vi.fn(),
}));

vi.mock("node:child_process", () => ({
  spawn: mocks.spawn,
}));

vi.mock("../../src/lib/which.js", () => ({
  whichSync: mocks.whichSync,
}));

import {
  copyToClipboard,
  setupCopyKeyListener,
} from "../../src/lib/clipboard.js";

function createFakeProcess() {
  const proc = new EventEmitter() as EventEmitter & {
    stdin: EventEmitter & {
      end: ReturnType<typeof vi.fn>;
      write: ReturnType<typeof vi.fn>;
    };
  };
  const stdin = new EventEmitter() as EventEmitter & {
    end: ReturnType<typeof vi.fn>;
    write: ReturnType<typeof vi.fn>;
  };
  stdin.write = vi.fn();
  stdin.end = vi.fn();
  proc.stdin = stdin;
  return proc;
}

describe("copyToClipboard", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  test("returns false without spawning when no clipboard command is available", async () => {
    mocks.whichSync.mockReturnValue(null);

    await expect(copyToClipboard("hello")).resolves.toBe(false);
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  test("writes text to stdin and returns true on exit code 0", async () => {
    mocks.whichSync.mockReturnValue("/usr/bin/pbcopy");
    const proc = createFakeProcess();
    proc.stdin.end.mockImplementation(() => {
      queueMicrotask(() => proc.emit("close", 0));
    });
    mocks.spawn.mockReturnValue(proc);

    await expect(copyToClipboard("copied text")).resolves.toBe(true);
    expect(proc.stdin.end).toHaveBeenCalledWith("copied text");
  });

  test("returns false on non-zero exit code", async () => {
    mocks.whichSync.mockReturnValue("/usr/bin/pbcopy");
    const proc = createFakeProcess();
    proc.stdin.end.mockImplementation(() => {
      queueMicrotask(() => proc.emit("close", 1));
    });
    mocks.spawn.mockReturnValue(proc);

    await expect(copyToClipboard("copied text")).resolves.toBe(false);
  });

  test("returns false without crashing when stdin emits EPIPE", async () => {
    mocks.whichSync.mockReturnValue("/usr/bin/xclip");
    const proc = createFakeProcess();
    proc.stdin.end.mockImplementation(() => {
      proc.stdin.emit(
        "error",
        Object.assign(new Error("broken pipe"), { code: "EPIPE" }),
      );
      proc.emit("close", 1);
    });
    mocks.spawn.mockReturnValue(proc);

    await expect(copyToClipboard("copied text")).resolves.toBe(false);
  });

  test("returns false without crashing when spawn emits an error event", async () => {
    mocks.whichSync.mockReturnValue("/usr/bin/pbcopy");
    const proc = createFakeProcess();
    proc.stdin.end.mockImplementation(() => {
      proc.emit(
        "error",
        Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }),
      );
    });
    mocks.spawn.mockReturnValue(proc);

    await expect(copyToClipboard("copied text")).resolves.toBe(false);
  });
});

describe("setupCopyKeyListener", () => {
  test("returns a no-op cleanup for non-TTY streams", () => {
    const stdin = Object.assign(new EventEmitter(), {
      isTTY: false,
      setRawMode: vi.fn(),
      resume: vi.fn(),
      pause: vi.fn(),
    }) as unknown as NodeJS.ReadStream;

    const cleanup = setupCopyKeyListener(stdin, () => "text");
    cleanup();
    expect(stdin.setRawMode).not.toHaveBeenCalled();
  });

  test("cleanup is idempotent on TTY streams", () => {
    const setRawMode = vi.fn();
    const resume = vi.fn();
    const pause = vi.fn();
    const stdin = Object.assign(new EventEmitter(), {
      isTTY: true,
      setRawMode,
      resume,
      pause,
    }) as unknown as NodeJS.ReadStream;

    const cleanup = setupCopyKeyListener(stdin, () => "text");
    cleanup();
    cleanup();

    expect(setRawMode).toHaveBeenCalledTimes(2);
    expect(setRawMode).toHaveBeenNthCalledWith(1, true);
    expect(setRawMode).toHaveBeenNthCalledWith(2, false);
    expect(pause).toHaveBeenCalledTimes(1);
  });
});
