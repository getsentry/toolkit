import { describe, expect, test } from "vitest";
import { mapBounded } from "../../src/lib/fan-out.js";

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = () => {};
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("mapBounded", () => {
  test("keeps input order when calls finish out of order", async () => {
    const gates = [deferred(), deferred(), deferred()];
    const result = mapBounded(
      [0, 1, 2],
      async (item) => {
        await gates[item]?.promise;
        return item * 10;
      },
      3,
    );
    gates[2]?.resolve();
    gates[0]?.resolve();
    gates[1]?.resolve();
    expect(await result).toEqual([0, 10, 20]);
  });

  test("runs at most `concurrency` calls at once", async () => {
    let inFlight = 0;
    let peak = 0;
    const result = await mapBounded(
      Array.from({ length: 10 }, (_, i) => i),
      async (item) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 1));
        inFlight -= 1;
        return item;
      },
      3,
    );
    expect(result).toHaveLength(10);
    expect(peak).toBe(3);
  });

  test("passes the index and accepts any iterable and sync results", async () => {
    const result = await mapBounded(
      new Set(["a", "b"]),
      (item, index) => `${item}${index}`,
      2,
    );
    expect(result).toEqual(["a0", "b1"]);
  });

  test("rejects with the first error", async () => {
    await expect(
      mapBounded(
        [1, 2],
        async (item) => {
          if (item === 2) {
            throw new Error("boom");
          }
          return await Promise.resolve(item);
        },
        2,
      ),
    ).rejects.toThrow("boom");
  });

  test("resolves an empty list to an empty array", async () => {
    expect(await mapBounded([], () => 1, 2)).toEqual([]);
  });
});
