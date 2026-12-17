import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { spawnMock, whichSyncMock, generateQRCodeMock } = vi.hoisted(() => ({
  spawnMock: vi.fn(),
  whichSyncMock: vi.fn(),
  generateQRCodeMock: vi.fn(),
}));

vi.mock("node:child_process", () => ({
  spawn: spawnMock,
}));

vi.mock("../../src/lib/which.js", () => ({
  whichSync: whichSyncMock,
}));

vi.mock("../../src/lib/qrcode.js", () => ({
  generateQRCode: generateQRCodeMock,
}));

import {
  openBrowser,
  openInBrowser,
  openOrShowUrl,
} from "../../src/lib/browser.js";

function createFakeProcess(): ChildProcess & {
  unref: ReturnType<typeof vi.fn<() => void>>;
} {
  const proc = new EventEmitter() as ChildProcess & {
    unref: ReturnType<typeof vi.fn<() => void>>;
  };
  proc.unref = vi.fn<() => void>();
  return proc;
}

describe("browser utilities", () => {
  const originalPlatform = process.platform;

  beforeEach(() => {
    vi.useFakeTimers();
    spawnMock.mockReset();
    whichSyncMock.mockReset();
    generateQRCodeMock.mockReset();
    generateQRCodeMock.mockResolvedValue("[QR]");
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(process, "platform", {
      value: originalPlatform,
      configurable: true,
    });
    vi.restoreAllMocks();
  });

  describe("openBrowser", () => {
    it("returns false when no platform opener is found", async () => {
      whichSyncMock.mockReturnValue(null);

      await expect(openBrowser("https://sentry.io")).resolves.toBe(false);
      expect(spawnMock).not.toHaveBeenCalled();
    });

    it("returns false immediately when spawn emits an error", async () => {
      Object.defineProperty(process, "platform", {
        value: "linux",
        configurable: true,
      });
      whichSyncMock.mockReturnValue("/usr/bin/xdg-open");
      const proc = createFakeProcess();
      spawnMock.mockReturnValue(proc);

      const promise = openBrowser("https://sentry.io");
      proc.emit(
        "error",
        Object.assign(new Error("ENOENT"), { code: "ENOENT" }),
      );

      await expect(promise).resolves.toBe(false);
      expect(proc.unref).not.toHaveBeenCalled();
    });

    it("returns false immediately when the opener exits non-zero (e.g. headless xdg-open)", async () => {
      Object.defineProperty(process, "platform", {
        value: "linux",
        configurable: true,
      });
      whichSyncMock.mockReturnValue("/usr/bin/xdg-open");
      const proc = createFakeProcess();
      spawnMock.mockReturnValue(proc);

      const promise = openBrowser("https://sentry.io");
      proc.emit("exit", 3, null);

      await expect(promise).resolves.toBe(false);
      expect(proc.unref).not.toHaveBeenCalled();
    });

    it("returns false when the opener terminates via signal", async () => {
      Object.defineProperty(process, "platform", {
        value: "darwin",
        configurable: true,
      });
      whichSyncMock.mockReturnValue("/usr/bin/open");
      const proc = createFakeProcess();
      spawnMock.mockReturnValue(proc);

      const promise = openBrowser("https://sentry.io");
      proc.emit("exit", null, "SIGTERM");

      await expect(promise).resolves.toBe(false);
      expect(proc.unref).not.toHaveBeenCalled();
    });

    it("returns true immediately when the opener exits with code 0", async () => {
      Object.defineProperty(process, "platform", {
        value: "darwin",
        configurable: true,
      });
      whichSyncMock.mockReturnValue("/usr/bin/open");
      const proc = createFakeProcess();
      spawnMock.mockReturnValue(proc);

      const promise = openBrowser("https://sentry.io");
      proc.emit("exit", 0, null);

      await expect(promise).resolves.toBe(true);
      expect(proc.unref).not.toHaveBeenCalled();
    });

    it("detaches and returns true when the opener stays running past the settle window", async () => {
      Object.defineProperty(process, "platform", {
        value: "linux",
        configurable: true,
      });
      whichSyncMock.mockReturnValue("/usr/bin/xdg-open");
      const proc = createFakeProcess();
      spawnMock.mockReturnValue(proc);

      const promise = openBrowser("https://sentry.io");
      await vi.advanceTimersByTimeAsync(500);

      await expect(promise).resolves.toBe(true);
      expect(proc.unref).toHaveBeenCalledTimes(1);

      // Late errors after detach must remain absorbed instead of throwing
      expect(() => proc.emit("error", new Error("late error"))).not.toThrow();
    });

    it("returns false when spawn throws synchronously", async () => {
      Object.defineProperty(process, "platform", {
        value: "darwin",
        configurable: true,
      });
      whichSyncMock.mockReturnValue("/usr/bin/open");
      spawnMock.mockImplementation(() => {
        throw new Error("spawn failed");
      });

      await expect(openBrowser("https://sentry.io")).resolves.toBe(false);
    });
  });

  describe("openOrShowUrl and openInBrowser", () => {
    it("falls back to URL and QR code when the opener exits non-zero", async () => {
      Object.defineProperty(process, "platform", {
        value: "linux",
        configurable: true,
      });
      whichSyncMock.mockReturnValue("/usr/bin/xdg-open");
      const proc = createFakeProcess();
      spawnMock.mockReturnValue(proc);

      const chunks: string[] = [];
      vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
        chunks.push(String(chunk));
        return true;
      });

      const promise = openOrShowUrl("https://sentry.io/issues/1/");
      proc.emit("exit", 4, null);

      await expect(promise).resolves.toBe(false);
      const output = chunks.join("");
      expect(output).toContain("Could not open browser");
      expect(output).toContain("https://sentry.io/issues/1/");
      expect(output).toContain("[QR]");
    });

    it("prints a helpful message when openInBrowser receives no URL", async () => {
      const chunks: string[] = [];
      vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
        chunks.push(String(chunk));
        return true;
      });

      await openInBrowser(undefined, "issue");

      expect(chunks.join("")).toBe("No URL available for this issue.\n");
      expect(spawnMock).not.toHaveBeenCalled();
    });
  });
});
