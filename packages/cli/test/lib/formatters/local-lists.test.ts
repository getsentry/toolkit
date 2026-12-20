import { describe, expect, test } from "vitest";
import {
  formatLocalEventList,
  formatLocalLogList,
  formatLocalSessionList,
  formatLocalTraceList,
} from "../../../src/lib/formatters/local-lists.js";
import { stripAnsi } from "../../../src/lib/formatters/plain-detect.js";

describe("formatLocalEventList", () => {
  test("shows a batch count only when the tail would", () => {
    const table = stripAnsi(
      formatLocalEventList({
        events: [
          { eventId: "a".repeat(32), type: "span", title: "GET /ok", count: 0 },
          {
            eventId: "b".repeat(32),
            type: "span",
            title: "GET /api",
            count: 2,
          },
          { eventId: "c".repeat(32), type: "feedback", title: "Broken" },
        ],
      }),
    );
    expect(table).toContain("span (2)");
    expect(table).not.toContain("span (0)");
  });
});

describe("formatLocalTraceList", () => {
  test("shows each trace's duration and failed spans", () => {
    const table = stripAnsi(
      formatLocalTraceList({
        traces: [
          {
            traceId: "0123456789abcdef0123456789abcdef",
            root: "POST /v1/threads",
            durationMs: 6652,
            spanCount: 6,
            failedSpanCount: 1,
            errorCount: 1,
            logCount: 0,
          },
        ],
      }),
    );
    expect(table).toContain("01234567");
    expect(table).toContain("6.65s");
    expect(table).toContain("6 spans, 1 failed");
  });

  test("says when there are no traces", () => {
    expect(formatLocalTraceList({ traces: [] })).toBe("No traces found.");
  });
});

describe("formatLocalSessionList", () => {
  test("cuts a long directory from the start so its folder stays visible", () => {
    const session = (id: string, label: string, cwd: string) => ({
      id,
      label,
      cwd,
      createdAt: 0,
      lastActivityAt: Date.now(),
      state: "open",
    });
    const table = stripAnsi(
      formatLocalSessionList({
        sessions: [
          session("a".repeat(36), "web", "/home/me/src/toolkit/packages/cli"),
          session("b".repeat(36), "worker", "C:\\Users\\me\\src\\acme\\cli"),
        ],
      }),
    );
    expect(table).toMatch(/\u2026[^\u2502]*\/cli /);
    expect(table).toMatch(/\u2026[^\u2502]*acme\\cli /);
    expect(table).not.toContain("/home/me");
  });
});

describe("formatLocalLogList", () => {
  test("shows trace prefixes that stay unique among the session's traces", () => {
    const output = stripAnsi(
      formatLocalLogList({
        logs: [{ body: "started", level: "info", traceId: "abcdef0123aa" }],
        hasMore: false,
        sessionIds: ["abcdef0123aa", "abcdef0123bb"],
      }),
    );
    expect(output).toContain("abcdef0123a");
    expect(output).toContain("started");
  });

  test("says when there are no logs", () => {
    expect(formatLocalLogList({ logs: [], hasMore: false })).toBe(
      "No logs found.",
    );
  });
});
