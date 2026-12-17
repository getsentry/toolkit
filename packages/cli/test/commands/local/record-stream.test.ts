import { describe, expect, test } from "vitest";
import { createRecordStream } from "../../../src/commands/local/record-stream.js";

/** Collect the yields of `until(done)` and what it returned or threw. */
async function drain<R>(
  gen: AsyncGenerator<{ data: number }, R, unknown>,
): Promise<{ records: number[]; result?: R; error?: unknown }> {
  const records: number[] = [];
  try {
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- reads the generator in order
      const next = await gen.next();
      if (next.done) {
        return { records, result: next.value };
      }
      records.push(next.value.data);
    }
  } catch (error) {
    return { records, error };
  }
}

describe("createRecordStream", () => {
  test("yields records pushed before and while waiting, then returns", async () => {
    const stream = createRecordStream<number>();
    stream.push(1);
    const done = new Promise<string>((resolve) => {
      setTimeout(() => {
        stream.push(2);
        stream.push(3);
        resolve("exited");
      }, 10);
    });

    expect(await drain(stream.until(done))).toEqual({
      records: [1, 2, 3],
      result: "exited",
    });
  });

  test("yields the queued records before it throws", async () => {
    const stream = createRecordStream<number>();
    stream.push(1);
    const failure = new Error("spawn failed");

    expect(await drain(stream.until(Promise.reject(failure)))).toEqual({
      records: [1],
      error: failure,
    });
  });
});
