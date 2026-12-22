/** Which commands read organization `@local`, and how the others refuse it. */

import { afterEach, describe, expect, test } from "vitest";
import { routes } from "../../src/app.js";
import {
  enterCommand,
  hasSpacedLocalSession,
  LOCAL_COMMANDS,
  resetLocalServerForTesting,
  targetInHint,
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
      ["events", "event list"],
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
      expect(accepts("issue resolve", target), target).toBe(false);
    }
    expect(() => enterCommand("issue explain", ["@local/1"])).toThrow(
      /'sentry issue explain' is not available on Sentry Local.*trace list, trace view.*explore/s,
    );
  });

  test("leaves other arguments alone", () => {
    expect(accepts("issue resolve", "local/web")).toBe(true);
    expect(accepts("issue resolve", "@latest")).toBe(true);
    // The version of an npm package in the scope `@local`.
    expect(accepts("release view", "@local/web@1.0.0")).toBe(true);
  });
});

test("hasSpacedLocalSession tells a session name from several pasted IDs", () => {
  const hex = "ab".repeat(16);
  for (const arg of [
    "@local/my app",
    "@local/my app/12",
    "@local/2 apps/12",
    "@local/build 12",
    `@local/my app/${hex}`,
    "@local/my app/@latest",
  ]) {
    expect(hasSpacedLocalSession(arg), arg).toBe(true);
  }
  for (const arg of [
    "@local/web",
    "@local/1 2",
    "@local/1 @local/2",
    "@local/web/1\n@local/web/2",
    `@local/web ${hex}`,
    "acme/my app",
  ]) {
    expect(hasSpacedLocalSession(arg), arg).toBe(false);
  }
});

test("targetInHint quotes a @local target only when the shell needs it", () => {
  expect(targetInHint("@local/my app/<id>")).toBe("'@local/my app/<id>'");
  expect(targetInHint("@local/it's")).toBe(`'@local/it'"'"'s'`);
  for (const target of [
    "@local/web/<trace-id>",
    "@local/café",
    "acme/my app",
  ]) {
    expect(targetInHint(target)).toBe(target);
  }
});
