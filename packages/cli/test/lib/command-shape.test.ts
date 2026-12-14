/**
 * The shape every command takes, across the real route tree:
 *
 * - Each action is its own verb subcommand (`issue assign`, `issue priority`,
 *   `issue resolve`), not a catch-all such as `issue edit --priority high`
 *   whose flags pick what to change.
 * - What a command cannot run without is a positional. Flags are optional
 *   add-ons, such as `--reason` or `--json`.
 *
 * See "Command Shape" in `packages/cli/AGENTS.md`. The commands that predate
 * these rules are listed below. The lists only shrink: an entry that no
 * longer breaks the rule fails here, so remove it once its command follows
 * the rule.
 */

import { describe, expect, test } from "vitest";
import { routes } from "../../src/app.js";
import {
  type Command,
  extractFlags,
  isCommand,
  isRouteMap,
  type RouteMap,
} from "../../src/lib/introspect.js";

/**
 * Subcommand names that change whatever their flags say, instead of naming
 * one action.
 */
const CATCH_ALL_NAMES = new Set([
  "change",
  "edit",
  "modify",
  "patch",
  "set",
  "update",
]);

/**
 * Catch-all commands allowed by name. The alert and widget ones predate the
 * rule: each edits a definition of many fields that a user changes together.
 */
const CATCH_ALL_EXCEPTIONS = new Set([
  "alert issues edit",
  "alert metrics edit",
  "dashboard widget edit",
  // An attribute's context is a brief, details, and examples, saved together
  // and kept unless passed; only `attribute context delete` removes them.
  "attribute context edit",
]);

/** Flags that predate the rule, as `<command> --<flag>`. */
const REQUIRED_FLAG_EXCEPTIONS = new Set([
  // Predate the rule
  "alert issues create --name",
  "alert metrics create --name",
  "alert metrics create --query",
  "alert metrics create --aggregate",
  "alert metrics create --dataset",
  "alert metrics create --time-window",
  "dashboard widget add --display",
  "dashboard restore --revision",
  "snapshots upload --app-id",
  // Keep the flags of the sentry-cli v3 commands they mirror
  "debug-files bundle-jvm --output",
  "debug-files bundle-jvm --debug-id",
  "debug-files dart-symbol-map upload --debug-id",
  "sourcemap react-native gradle --sourcemap",
  "sourcemap react-native gradle --bundle",
]);

/**
 * Every visible command, once, by its first path: a command an alias or a
 * second route reaches is the same object.
 */
function visibleCommands(
  routeMap: RouteMap,
  prefix: readonly string[] = [],
  seen = new Set<Command>(),
): { path: string; name: string; command: Command }[] {
  return routeMap.getAllEntries().flatMap((entry) => {
    if (entry.hidden) {
      return [];
    }
    const segments = [...prefix, entry.name.original];
    if (isRouteMap(entry.target)) {
      return visibleCommands(entry.target, segments, seen);
    }
    if (!isCommand(entry.target) || seen.has(entry.target)) {
      return [];
    }
    seen.add(entry.target);
    return [
      {
        path: segments.join(" "),
        name: entry.name.original,
        command: entry.target,
      },
    ];
  });
}

const commands = visibleCommands(routes as unknown as RouteMap);

/** `<command> --<flag>` for every visible flag a command cannot run without. */
const requiredFlags = commands.flatMap(({ path, command }) =>
  extractFlags(command.parameters.flags)
    .filter(
      (flag) => !(flag.hidden || flag.optional) && flag.default === undefined,
    )
    .map((flag) => `${path} --${flag.name}`),
);

const catchAllCommands = commands
  .filter(({ name }) => CATCH_ALL_NAMES.has(name))
  .map(({ path }) => path);

describe("command shape", () => {
  test("walks the route tree", () => {
    expect(commands.length).toBeGreaterThan(50);
  });

  test("no flag is required; take the value as a positional", () => {
    expect(
      requiredFlags.filter((flag) => !REQUIRED_FLAG_EXCEPTIONS.has(flag)),
    ).toEqual([]);
  });

  test("each required-flag exception still has its required flag", () => {
    const required = new Set(requiredFlags);
    expect(
      [...REQUIRED_FLAG_EXCEPTIONS].filter((flag) => !required.has(flag)),
    ).toEqual([]);
  });

  test("each action is a verb subcommand, not a catch-all edit command", () => {
    expect(
      catchAllCommands.filter((path) => !CATCH_ALL_EXCEPTIONS.has(path)),
    ).toEqual([]);
  });

  test("each catch-all exception still exists", () => {
    const present = new Set(catchAllCommands);
    expect(
      [...CATCH_ALL_EXCEPTIONS].filter((path) => !present.has(path)),
    ).toEqual([]);
  });
});
