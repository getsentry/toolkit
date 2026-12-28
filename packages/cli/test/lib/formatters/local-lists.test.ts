import { describe, expect, test } from "vitest";
import { formatLocalSessionList } from "../../../src/lib/formatters/local-lists.js";
import { stripAnsi } from "../../../src/lib/formatters/plain-detect.js";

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
