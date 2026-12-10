/**
 * Vitest setup file: `vi.useFakeTimers()` also controls `sleep(ms)` from
 * `node:timers/promises`, which the CLI sleeps with (see AGENTS.md) and which
 * vitest does not fake on its own.
 */
import type { TimerOptions } from "node:timers";
import { vi } from "vitest";

vi.mock("node:timers/promises", async (importOriginal) => {
  const timers = await importOriginal<typeof import("node:timers/promises")>();

  function sleep<T>(
    ms?: number,
    value?: T,
    options?: TimerOptions,
  ): Promise<T> {
    // Sleep for real unless the test turned on fake timers. A sleep with an
    // abort signal also stays real, since a fake one would ignore the signal.
    if (!vi.isFakeTimers() || options) {
      return timers.setTimeout(ms, value, options);
    }
    return new Promise((resolve) => {
      globalThis.setTimeout(() => resolve(value as T), ms);
    });
  }

  return { ...timers, setTimeout: sleep };
});
