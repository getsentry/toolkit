/** When a process may start, given what it depends on. */

import { describe, expect, test } from "vitest";
import {
  type Dependency,
  type DependencyState,
  dependencyStatus,
  findCycle,
} from "../../../src/commands/local/process-dependencies.js";

describe("dependencyStatus", () => {
  const state = (overrides: Partial<DependencyState> = {}) => ({
    started: false,
    ready: false,
    ended: false,
    succeeded: false,
    ...overrides,
  });
  const states = {
    waiting: state(),
    running: state({ started: true }),
    ready: state({ started: true, ready: true }),
    done: state({ started: true, ended: true, succeeded: true }),
    crashed: state({ started: true, ended: true }),
    "done while ready": state({ started: true, ready: true, ended: true }),
    skipped: state({ ended: true }),
  };

  test.each<[Dependency["condition"], Record<keyof typeof states, string>]>([
    [
      "process_started",
      {
        waiting: "waiting",
        running: "met",
        ready: "met",
        done: "met",
        crashed: "met",
        "done while ready": "met",
        skipped: "failed",
      },
    ],
    [
      "process_completed",
      {
        waiting: "waiting",
        running: "waiting",
        ready: "waiting",
        done: "met",
        crashed: "met",
        "done while ready": "met",
        skipped: "met",
      },
    ],
    [
      "process_completed_successfully",
      {
        waiting: "waiting",
        running: "waiting",
        ready: "waiting",
        done: "met",
        crashed: "failed",
        "done while ready": "failed",
        skipped: "failed",
      },
    ],
    [
      "process_healthy",
      {
        waiting: "waiting",
        running: "waiting",
        ready: "met",
        done: "failed",
        crashed: "failed",
        "done while ready": "met",
        skipped: "failed",
      },
    ],
  ])("%s", (condition, expected) => {
    const actual = Object.fromEntries(
      Object.entries(states).map(([name, value]) => {
        const status = dependencyStatus([{ name, condition }], () => value);
        return [name, typeof status === "string" ? status : "failed"];
      }),
    );
    expect(actual).toEqual(expected);
  });

  test("needs every dependency, and fails as soon as one does", () => {
    const status = (a: DependencyState, b: DependencyState) =>
      dependencyStatus(
        [
          { name: "a", condition: "process_healthy" },
          { name: "b", condition: "process_healthy" },
        ],
        (name) => (name === "a" ? a : b),
      );
    expect(status(states.ready, states.ready)).toBe("met");
    expect(status(states.ready, states.running)).toBe("waiting");
    expect(status(states.running, states.crashed)).toEqual({
      failed: { name: "b", condition: "process_healthy" },
    });
  });
});

describe("findCycle", () => {
  test("names the processes in the circle", () => {
    expect(
      findCycle(
        new Map([
          ["web", ["api"]],
          ["api", ["db"]],
          ["db", ["api"]],
        ]),
      ),
    ).toEqual(["api", "db", "api"]);
  });

  test("allows two ways to one process", () => {
    expect(
      findCycle(
        new Map([
          ["web", ["api", "db"]],
          ["api", ["db"]],
          ["db", []],
        ]),
      ),
    ).toBeUndefined();
  });
});
