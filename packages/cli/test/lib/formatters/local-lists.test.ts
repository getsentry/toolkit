import { describe, expect, test } from "vitest";
import {
  formatLocalEventList,
  formatLocalSessionList,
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
