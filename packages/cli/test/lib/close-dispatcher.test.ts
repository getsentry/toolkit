import { afterEach, describe, expect, test, vi } from "vitest";
import { closeGlobalDispatcher } from "../../src/lib/close-dispatcher.js";
import { logger, setLogLevel } from "../../src/lib/logger.js";

const GLOBAL_DISPATCHER = Symbol.for("undici.globalDispatcher.1");
const global = globalThis as Record<PropertyKey, unknown>;
const original = global[GLOBAL_DISPATCHER];
const originalLevel = logger.level;

afterEach(() => {
  setLogLevel(originalLevel);
  if (original === undefined) {
    delete global[GLOBAL_DISPATCHER];
  } else {
    global[GLOBAL_DISPATCHER] = original;
  }
});

describe("closeGlobalDispatcher", () => {
  test("destroys the global dispatcher with the dispatcher as `this`", async () => {
    const dispatcher = {
      destroyed: false,
      destroy() {
        this.destroyed = true;
        return Promise.resolve();
      },
    };
    global[GLOBAL_DISPATCHER] = dispatcher;

    await closeGlobalDispatcher();

    expect(dispatcher.destroyed).toBe(true);
  });

  test("resolves without throwing when no dispatcher is registered", async () => {
    delete global[GLOBAL_DISPATCHER];

    await expect(closeGlobalDispatcher()).resolves.toBeUndefined();
  });

  test("resolves when the dispatcher has no callable destroy method", async () => {
    global[GLOBAL_DISPATCHER] = {};
    await expect(closeGlobalDispatcher()).resolves.toBeUndefined();

    global[GLOBAL_DISPATCHER] = { destroy: "not-a-function" };
    await expect(closeGlobalDispatcher()).resolves.toBeUndefined();

    global[GLOBAL_DISPATCHER] = null;
    await expect(closeGlobalDispatcher()).resolves.toBeUndefined();
  });

  test("logs and swallows both async rejections and sync throws from destroy", async () => {
    const writes: string[] = [];
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation((chunk) => {
        writes.push(String(chunk));
        return true;
      });
    setLogLevel(4);

    try {
      global[GLOBAL_DISPATCHER] = {
        destroy: () => Promise.reject(new Error("socket teardown failed")),
      };
      await expect(closeGlobalDispatcher()).resolves.toBeUndefined();

      global[GLOBAL_DISPATCHER] = {
        destroy: () => {
          throw new Error("sync teardown failed");
        },
      };
      await expect(closeGlobalDispatcher()).resolves.toBeUndefined();
    } finally {
      stderrSpy.mockRestore();
    }

    const output = writes.join("");
    expect(output).toContain("close-dispatcher");
    expect(output).toContain("socket teardown failed");
    expect(output).toContain("sync teardown failed");
  });
});
