import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  decodeWorkerMatches,
  getWorkerPool,
  terminatePool,
  type WorkerGrepRequest,
} from "../../../src/lib/scan/worker-pool.js";

type Listener = (event: unknown) => void;

class FakeWorker {
  static instances: FakeWorker[] = [];

  private readonly listeners = new Map<string, Set<Listener>>();
  posted: unknown[] = [];
  refCount = 0;
  unrefCount = 0;
  terminated = false;
  throwOnPostMessage: Error | null = null;
  throwOnTerminate: Error | null = null;

  constructor(_url: string) {
    FakeWorker.instances.push(this);
  }

  addEventListener(type: string, listener: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }

  emit(type: string, event: unknown): void {
    const set = this.listeners.get(type);
    if (!set) {
      return;
    }
    for (const listener of set) {
      listener(event);
    }
  }

  postMessage(message: unknown): void {
    if (this.throwOnPostMessage) {
      throw this.throwOnPostMessage;
    }
    this.posted.push(message);
  }

  ref(): void {
    this.refCount += 1;
  }

  unref(): void {
    this.unrefCount += 1;
  }

  terminate(): void {
    this.terminated = true;
    if (this.throwOnTerminate) {
      throw this.throwOnTerminate;
    }
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

const SAMPLE_REQUEST: WorkerGrepRequest = {
  paths: ["/repo/a.ts"],
  patternSource: "foo",
  flags: "",
  maxLineLength: 200,
  maxMatchesPerFile: 10,
  literal: "foo",
};

describe("scan worker-pool", () => {
  const originalWorker = globalThis.Worker;
  let createObjectUrlSpy: ReturnType<typeof vi.spyOn>;
  let revokeObjectUrlSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    FakeWorker.instances = [];
    vi.stubGlobal("Worker", FakeWorker);
    createObjectUrlSpy = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:fake-worker");
    revokeObjectUrlSpy = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    terminatePool();
    vi.stubGlobal("Worker", originalWorker);
    createObjectUrlSpy.mockRestore();
    revokeObjectUrlSpy.mockRestore();
  });

  test("rejects dispatch and cleans up inflight/ref state when postMessage throws", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      const pool = getWorkerPool();
      const first = FakeWorker.instances[0];
      expect(first).toBeDefined();
      first?.emit("message", { data: { type: "ready" } });

      if (first) {
        first.throwOnPostMessage = new Error("DataCloneError");
      }
      const unrefBefore = first?.unrefCount ?? 0;

      await expect(pool.dispatch(SAMPLE_REQUEST)).rejects.toThrow(
        "DataCloneError",
      );
      await new Promise((r) => setTimeout(r, 10));

      expect(unhandled).toHaveLength(0);
      expect(pool.workers[0]?.inflight).toBe(0);
      expect(pool.workers[0]?.pending).toHaveLength(0);
      expect(first?.unrefCount).toBe(unrefBefore + 1);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("cleans up ready listener and rejects ready without unhandled rejections when worker errors before ready", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      const pool = getWorkerPool();
      const first = FakeWorker.instances[0];
      const second = FakeWorker.instances[1];
      expect(first).toBeDefined();
      expect(second).toBeDefined();

      // Worker 0 crashes before ever sending "ready" (no dispatch yet).
      first?.emit("error", { message: "boot crash" });
      await new Promise((r) => setTimeout(r, 10));

      expect(unhandled).toHaveLength(0);
      expect(pool.workers[0]?.alive).toBe(false);
      // Only the main result handler remains; readyHandler was removed.
      expect(first?.listenerCount("message")).toBe(1);

      // Next dispatch skips the dead worker and uses worker 1.
      second?.emit("message", { data: { type: "ready" } });
      const promise = pool.dispatch(SAMPLE_REQUEST);
      await Promise.resolve();
      expect(second?.posted).toHaveLength(1);
      second?.emit("message", {
        data: {
          type: "result",
          ints: new Uint32Array(0),
          linePoolBytes: new Uint8Array(0),
        },
      });
      const res = await promise;
      expect(res.ints.length).toBe(0);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("terminatePool rejects pending dispatches, tolerates throwing terminate(), and revokes blob URL", async () => {
    const pool = getWorkerPool();
    for (const w of FakeWorker.instances) {
      w.throwOnTerminate = new Error("already terminated");
    }

    const pending = pool.dispatch(SAMPLE_REQUEST);
    terminatePool();

    await expect(pending).rejects.toThrow("worker pool terminated");
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith("blob:fake-worker");
    for (const w of FakeWorker.instances) {
      expect(w.terminated).toBe(true);
    }
  });

  test("decodeWorkerMatches preserves BOM offsets and attaches mtimes", () => {
    const lineWithBom = "\uFEFFconst dsn = 'x';";
    const bytes = new TextEncoder().encode(lineWithBom);
    const ints = new Uint32Array([0, 1, 0, lineWithBom.length]);
    const matches = decodeWorkerMatches(
      { ints, linePoolBytes: bytes },
      ["/repo/src/index.ts"],
      ["src/index.ts"],
      [12345],
    );

    expect(matches).toEqual([
      {
        path: "src/index.ts",
        absolutePath: "/repo/src/index.ts",
        lineNum: 1,
        line: lineWithBom,
        mtime: 12345,
      },
    ]);
  });
});
