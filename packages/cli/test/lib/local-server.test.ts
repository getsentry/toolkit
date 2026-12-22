/** Which commands read organization `@local`, and how the others refuse it. */

import { afterEach, describe, expect, test } from "vitest";
import { routes } from "../../src/app.js";
import {
  enterCommand,
  LOCAL_COMMANDS,
  resetLocalServerForTesting,
} from "../../src/lib/local-server.js";

afterEach(resetLocalServerForTesting);

/** The command that a path as typed runs. */
function commandAt(path: string): unknown {
  let target: unknown = routes;
  for (const word of path.split(" ")) {
    target = (target as typeof routes).getRoutingTargetForInput(word);
  }
  const group = target as Partial<typeof routes> | undefined;
  return group?.getDefaultCommand?.() ?? target;
}

function accepts(command: string, target = "@local/web"): boolean {
  try {
    enterCommand(command, [target]);
    return true;
  } catch {
    return false;
  }
}

describe("enterCommand", () => {
  test("accepts @local in each supported command, however it is typed", () => {
    for (const command of LOCAL_COMMANDS) {
      expect(commandAt(command), command).toBeDefined();
      expect(accepts(command), command).toBe(true);
    }
    for (const [typed, command] of [
      ["traces", "trace list"],
      ["trace ls", "trace list"],
      ["trace", "trace view"],
      ["log show", "log view"],
      ["event", "event view"],
    ] as const) {
      expect(commandAt(typed), typed).toBe(commandAt(command));
      expect(accepts(typed), typed).toBe(true);
    }
  });

  test("refuses it in every other command, naming the supported ones", () => {
    for (const target of [
      "@local",
      "@local/",
      "@local/web",
      "@local/@latest",
    ]) {
      expect(accepts("issue view", target), target).toBe(false);
    }
    // The plural of `event` lists an issue's events.
    expect(accepts("events")).toBe(false);
    expect(() => enterCommand("issue list", ["@local/web"])).toThrow(
      /'sentry issue list' is not available on Sentry Local.*trace list, trace view.*explore/s,
    );
  });

  test("leaves other arguments alone", () => {
    expect(accepts("issue view", "local/web")).toBe(true);
    expect(accepts("issue view", "@latest")).toBe(true);
    // The version of an npm package in the scope `@local`.
    expect(accepts("release view", "@local/web@1.0.0")).toBe(true);
  });
});
