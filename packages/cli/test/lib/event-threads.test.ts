import { describe, expect, test } from "vitest";
import {
  eventStacksJson,
  formatEventStacks,
  selectEventStacks,
} from "../../src/lib/event-threads.js";
import { ValidationError } from "../../src/lib/errors.js";
import type { SentryEvent, Thread } from "../../src/types/index.js";

function eventWith(entries: unknown[]): SentryEvent {
  return { eventID: "abc123", entries };
}

const main: Thread = {
  id: 1,
  name: "main",
  crashed: true,
  current: true,
  stacktrace: { frames: [{ function: "handleCrash", filename: "app.py" }] },
};
const worker: Thread = {
  id: 2,
  name: "worker",
  state: "WAITING",
  stacktrace: { frames: [{ function: "pollQueue", filename: "queue.py" }] },
};
const threaded = eventWith([
  { type: "threads", data: { values: [main, worker] } },
]);

describe("selectEventStacks", () => {
  test("picks the crashed thread without a selector", () => {
    expect(selectEventStacks(threaded, undefined).threads).toEqual([main]);
  });

  test("picks a thread by ID or exact name", () => {
    expect(selectEventStacks(threaded, "2").threads).toEqual([worker]);
    expect(selectEventStacks(threaded, "worker").threads).toEqual([worker]);
  });

  test("@all picks every thread", () => {
    expect(selectEventStacks(threaded, "@all").threads).toEqual([main, worker]);
  });

  test("a selector that matches no thread is an error listing the threads", () => {
    expect(() => selectEventStacks(threaded, "render")).toThrow(
      ValidationError,
    );
    expect(() => selectEventStacks(threaded, "render")).toThrow(
      'No thread found with name "render". Event abc123 has threads 1 "main" (crashed), 2 "worker". Pass --thread a thread ID, exact name, or @all.',
    );
  });

  test("a selector that matches several threads is an error", () => {
    const twins = eventWith([
      {
        type: "threads",
        data: { values: [worker, { ...worker, id: 3 }] },
      },
    ]);
    expect(() => selectEventStacks(twins, "worker")).toThrow(
      'Multiple threads matched name "worker".',
    );
  });

  test("returns the event-level stack trace of an event without threads", () => {
    const stacktrace = { frames: [{ function: "captureMessage" }] };
    const message = eventWith([{ type: "stacktrace", data: stacktrace }]);
    expect(selectEventStacks(message, undefined)).toEqual({
      selector: undefined,
      threads: [],
      stacktrace,
    });
    expect(selectEventStacks(message, "@all").stacktrace).toEqual(stacktrace);
    expect(selectEventStacks(eventWith([]), undefined).stacktrace).toBeNull();
  });

  test("a selector on an event without threads is an error", () => {
    expect(() => selectEventStacks(eventWith([]), "1")).toThrow(
      "Event abc123 has no threads.",
    );
  });
});

describe("eventStacksJson", () => {
  test("returns threads in the MCP's structured shape", () => {
    expect(eventStacksJson(selectEventStacks(threaded, "2"))).toEqual({
      threads: [
        {
          id: 2,
          name: "worker",
          state: "WAITING",
          crashed: false,
          current: false,
          frameCount: 1,
          stacktrace: {
            frames: [{ function: "pollQueue", filename: "queue.py" }],
            framesOmitted: null,
          },
        },
      ],
      stacktrace: null,
    });
  });
});

describe("formatEventStacks", () => {
  test("renders the selected thread's frames", () => {
    const out = formatEventStacks(selectEventStacks(threaded, "2"));
    expect(out).toContain("Thread");
    expect(out).toContain("worker");
    expect(out).toContain("WAITING");
    expect(out).toContain("pollQueue");
    expect(out).not.toContain("handleCrash");
  });

  test("renders every thread with @all", () => {
    const out = formatEventStacks(selectEventStacks(threaded, "@all"));
    expect(out).toContain("handleCrash");
    expect(out).toContain("pollQueue");
  });

  test("leaves out a default thread without frames, whose stack is on the exception", () => {
    const crashed = eventWith([
      {
        type: "threads",
        data: { values: [{ ...main, stacktrace: null }, worker] },
      },
    ]);
    expect(formatEventStacks(selectEventStacks(crashed, undefined))).toBe("");
    expect(formatEventStacks(selectEventStacks(crashed, "1"))).toContain(
      "This thread has no stack trace.",
    );
  });

  test("renders an event-level stack trace", () => {
    const out = formatEventStacks(
      selectEventStacks(
        eventWith([
          { type: "stacktrace", data: { frames: [{ function: "capture" }] } },
        ]),
        undefined,
      ),
    );
    expect(out).toContain("Stack Trace");
    expect(out).toContain("capture");
  });
});
