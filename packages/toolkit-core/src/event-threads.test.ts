import { describe, expect, it } from "vitest";
import { type SelectableThread, selectThread } from "./event-threads.js";

const frames = { frames: [{}] };

describe("selectThread", () => {
  it("defaults to the crashed thread", () => {
    const threads: SelectableThread[] = [
      { id: 1, name: "main", stacktrace: frames },
      { id: 2, name: "worker", crashed: true },
    ];
    expect(selectThread(threads, undefined)).toEqual({
      kind: "selected",
      thread: threads[1],
    });
  });

  it("defaults to the first thread with frames when none crashed", () => {
    const threads: SelectableThread[] = [
      { id: 1, name: "idle", stacktrace: { frames: [] } },
      { id: 2, name: "main", stacktrace: frames },
    ];
    expect(selectThread(threads, undefined)).toEqual({
      kind: "selected",
      thread: threads[1],
    });
  });

  it("matches an exact name before an ID", () => {
    const threads: SelectableThread[] = [
      { id: 7, name: "1" },
      { id: 1, name: "main" },
    ];
    expect(selectThread(threads, "1")).toEqual({
      kind: "selected",
      thread: threads[0],
    });
  });

  it("matches a numeric string as an ID when no name matches", () => {
    const threads: SelectableThread[] = [{ id: "42", name: "main" }];
    expect(selectThread(threads, "42")).toEqual({
      kind: "selected",
      thread: threads[0],
    });
    expect(selectThread(threads, 42)).toEqual({
      kind: "selected",
      thread: threads[0],
    });
  });

  it("reports a selector that matches no thread or several", () => {
    const threads: SelectableThread[] = [
      { id: 1, name: "pool" },
      { id: 2, name: "pool" },
    ];
    expect(selectThread(threads, "pool")).toEqual({
      kind: "ambiguous",
      message: 'Multiple threads matched name "pool".',
    });
    expect(selectThread(threads, "main")).toEqual({
      kind: "not_found",
      message: 'No thread found with name "main".',
    });
    expect(selectThread(threads, "9")).toEqual({
      kind: "not_found",
      message: 'No thread found with name or ID "9".',
    });
    expect(selectThread([], undefined)).toEqual({
      kind: "not_found",
      message: "No threads were found.",
    });
  });
});
