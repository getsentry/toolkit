import { describe, expect, test } from "vitest";
import {
  formatEventThreadSelection,
  selectEventThread,
} from "../../src/lib/event-threads.js";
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

describe("selectEventThread", () => {
  test("picks the crashed thread without a selector", () => {
    expect(selectEventThread(threaded, undefined)).toMatchObject({
      status: "selected",
      thread: main,
    });
  });

  test("lists every thread when the selector matches none", () => {
    expect(selectEventThread(threaded, "render")).toEqual({
      status: "not_found",
      message:
        'No thread found with name "render". Pass --thread a thread ID or exact thread name.',
      thread: null,
      availableThreads: [
        {
          id: 1,
          name: "main",
          state: null,
          crashed: true,
          current: true,
          frameCount: 1,
        },
        {
          id: 2,
          name: "worker",
          state: "WAITING",
          crashed: false,
          current: false,
          frameCount: 1,
        },
      ],
      stacktrace: null,
    });
  });

  test("returns the event-level stack trace of an event without threads", () => {
    const stacktrace = { frames: [{ function: "captureMessage" }] };
    expect(
      selectEventThread(
        eventWith([{ type: "stacktrace", data: stacktrace }]),
        "1",
      ),
    ).toMatchObject({ status: "no_threads", thread: null, stacktrace });
    expect(selectEventThread(eventWith([]), undefined)).toMatchObject({
      status: "no_threads",
      message: "This event has no threads or stack trace.",
      stacktrace: null,
    });
  });
});

describe("formatEventThreadSelection", () => {
  test("renders the selected thread's frames", () => {
    const out = formatEventThreadSelection(selectEventThread(threaded, "2"));
    expect(out).toContain("Thread");
    expect(out).toContain("worker");
    expect(out).toContain("WAITING");
    expect(out).toContain("pollQueue");
    expect(out).not.toContain("handleCrash");
  });

  test("renders the threads to pick from when none matched", () => {
    const out = formatEventThreadSelection(selectEventThread(threaded, "x"));
    expect(out).toContain('No thread found with name "x"');
    expect(out).toContain("main");
    expect(out).toContain("worker");
    expect(out).not.toContain("pollQueue");
  });
});
