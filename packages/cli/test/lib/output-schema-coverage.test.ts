/**
 * Every visible command takes `--json` and declares an `output.schema`.
 *
 * `NO_JSON` lists the commands that can't take `--json`, with the reason.
 *
 * The schema drives `--fields` completion, the JSON field table in `--help`,
 * the skill references, and the typed SDK. `EXCEPTIONS` lists the commands
 * whose JSON has no fixed shape. `FROZEN` lists the commands that had no
 * schema when this check landed: it only shrinks. Delete an entry when its
 * command gets a schema; never add one.
 */

import { describe, expect, test } from "vitest";
import { routes } from "../../src/app.js";
import { extractAllRoutes, type RouteMap } from "../../src/lib/introspect.js";

/** Commands whose JSON output has no fixed shape, with the reason. */
const EXCEPTIONS: ReadonlyMap<string, string> = new Map([
  ["sentry explore", "rows hold the -F columns the query asks for"],
  ["sentry api", "returns the response of any Sentry API endpoint"],
  ["sentry schema", "returns any part of the Sentry API schema"],
]);

/** Commands that take no `--json`, with the reason. */
const NO_JSON: ReadonlyMap<string, string> = new Map([
  ["sentry mcp", "stdout carries the MCP server's JSON-RPC messages"],
  ["sentry wizard", "gets --json with a result record in a follow-up"],
]);

const FROZEN: readonly string[] = [
  "sentry agent-conversation view",
  "sentry alert issues list",
  "sentry alert issues view",
  "sentry alert metrics list",
  "sentry alert metrics view",
  "sentry auth login",
  "sentry auth logout",
  "sentry auth refresh",
  "sentry auth status",
  "sentry auth switch",
  "sentry auth token",
  "sentry auth whoami",
  "sentry build download",
  "sentry build upload",
  "sentry cli completion",
  "sentry cli defaults",
  "sentry cli feedback",
  "sentry cli fix",
  "sentry cli import",
  "sentry cli setup",
  "sentry cli uninstall",
  "sentry cli upgrade",
  "sentry code-mappings upload",
  "sentry debug-files bundle-jvm",
  "sentry debug-files bundle-sources",
  "sentry debug-files check",
  "sentry debug-files dart-symbol-map upload",
  "sentry debug-files find",
  "sentry debug-files print-sources",
  "sentry debug-files proguard upload",
  "sentry debug-files proguard uuid",
  "sentry debug-files upload",
  "sentry debug-files wasm split",
  "sentry docs list",
  "sentry docs query",
  "sentry dsn list",
  "sentry event send",
  "sentry help",
  "sentry info",
  "sentry integration delete",
  "sentry issue archive",
  "sentry issue assign",
  "sentry issue explain",
  "sentry issue link",
  "sentry issue merge",
  "sentry issue plan",
  "sentry issue priority",
  "sentry issue resolve",
  "sentry issue unassign",
  "sentry issue unlink",
  "sentry issue unresolve",
  "sentry local daemon restart",
  "sentry local daemon start",
  "sentry local daemon status",
  "sentry local daemon stop",
  "sentry local envelope list",
  "sentry local envelope view",
  "sentry local event list",
  "sentry local event view",
  "sentry local session close",
  "sentry local session create",
  "sentry local session list",
  "sentry local session reset",
  "sentry local session retention",
  "sentry local session view",
  "sentry local trace list",
  "sentry local trace view",
  "sentry log view",
  "sentry platform list",
  "sentry project delete",
  "sentry release propose-version",
  "sentry replay download",
  "sentry snapshots diff",
  "sentry snapshots download",
  "sentry snapshots upload",
  "sentry sourcemap inject",
  "sentry sourcemap react-native gradle",
  "sentry sourcemap react-native xcode",
  "sentry sourcemap resolve",
  "sentry sourcemap upload",
  "sentry span view",
  "sentry status show",
  "sentry token create",
  "sentry token delete",
  "sentry trace logs",
  "sentry trace view",
  "sentry trial start",
];

/** Every visible command. */
const visibleCommands = extractAllRoutes(routes as unknown as RouteMap).flatMap(
  (route) => route.commands,
);

/** Visible commands that take `--json`, by path, with whether they declare a schema. */
function jsonCommands(): Map<string, boolean> {
  return new Map(
    visibleCommands
      .filter((command) => command.flags.some((flag) => flag.name === "json"))
      .map((command) => [command.path, command.jsonFields !== undefined]),
  );
}

describe("--json", () => {
  const withoutJson = visibleCommands
    .filter((command) => !command.flags.some((flag) => flag.name === "json"))
    .map((command) => command.path);

  test("every visible command takes --json", () => {
    // Give the command an `output` config (see "Declaring Command Output"
    // in packages/cli/AGENTS.md) instead of adding an entry here.
    expect(withoutJson.filter((path) => !NO_JSON.has(path))).toEqual([]);
  });

  test("NO_JSON lists only commands without --json", () => {
    expect(
      [...NO_JSON.keys()].filter((path) => !withoutJson.includes(path)),
    ).toEqual([]);
  });
});

describe("output schemas", () => {
  const commands = jsonCommands();
  const missing = [...commands]
    .filter(([, hasSchema]) => !hasSchema)
    .map(([path]) => path);

  test("every --json command declares an output schema", () => {
    // Declare `output.schema` (see "Declaring Command Output" in
    // packages/cli/AGENTS.md) instead of adding an entry here.
    expect(
      missing.filter(
        (path) => !(EXCEPTIONS.has(path) || FROZEN.includes(path)),
      ),
    ).toEqual([]);
  });

  test("FROZEN drops each command that has a schema or is gone", () => {
    expect(FROZEN.filter((path) => !missing.includes(path))).toEqual([]);
  });

  test("EXCEPTIONS lists only --json commands without a schema", () => {
    expect(
      [...EXCEPTIONS.keys()].filter((path) => !missing.includes(path)),
    ).toEqual([]);
  });
});
