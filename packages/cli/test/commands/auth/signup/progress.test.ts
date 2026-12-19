import { describe, expect, test } from "vitest";
import { solvingMessage } from "../../../../src/commands/auth/signup/start.js";

describe("solvingMessage", () => {
  test("shows the attempt count", () => {
    expect(solvingMessage(87, 0)).toBe(
      "Proving you're not a robot... (attempt 87)",
    );
  });

  test("moves to the next message every 2.5 seconds", () => {
    expect(solvingMessage(1, 2499)).toMatch(/^Proving/);
    expect(solvingMessage(1, 2500)).toMatch(/^Doing a little math/);
  });

  test("wraps around after the last message", () => {
    expect(solvingMessage(1, 5 * 2500)).toMatch(/^Proving/);
  });
});
