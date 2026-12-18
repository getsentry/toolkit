/**
 * The shape every command takes, across the real route tree:
 *
 * - Each action is its own verb subcommand (`issue assign`, `issue priority`,
 *   `issue resolve`), not a catch-all such as `issue edit --priority high`
 *   whose flags pick what to change.
 * - What a command cannot run without is a positional. Flags are optional
 *   add-ons, such as `--reason` or `--json`.
 *
 * - Commands read `sentry <singular-noun> <verb>`: the top-level word is a
 *   group named after a singular noun, and the last word of a command is a
 *   verb or a plural noun, with the words `src/lib/command-vocabulary.ts`
 *   allows.
 *
 * See "Command Shape" in `packages/cli/AGENTS.md`. The commands that predate
 * the first two rules are listed below. The lists only shrink: an entry that
 * no longer breaks the rule fails here, so remove it once its command follows
 * the rule.
 */

import pluralize from "pluralize";
import { describe, expect, test } from "vitest";
import { routes } from "../../src/app.js";
import {
  COMMAND_NAME_EXCEPTIONS,
  PLURAL_GROUP_EXCEPTIONS,
  TOP_LEVEL_COMMANDS,
  VERB_SYNONYMS,
  VERBS,
} from "../../src/lib/command-vocabulary.js";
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
 * Commands whose name is a catch-all verb. The `edit` ones predate the rule:
 * each edits an alert rule or a widget, whose definition is many fields that
 * a user changes together.
 */
const CATCH_ALL_EXCEPTIONS = new Set([
  "alert issues edit",
  "alert metrics edit",
  "dashboard widget edit",
  // Sets one field, a project's platform, next to `platform list` and `view`
  "platform set",
]);

/** Flags that predate the rule, as `<command> --<flag>`. */
const REQUIRED_FLAG_EXCEPTIONS = new Set([
  // Predate the rule
  "alert issues create --name",
  "dashboard widget add --display",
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

const root = routes as unknown as RouteMap;
const commands = visibleCommands(root);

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

/**
 * Names that break the noun-verb rule until their rename ships. Only shrinks:
 * see "Command Shape" in `packages/cli/AGENTS.md`.
 */
const PENDING_RENAMES = new Set(["snapshots", "issue priority", "status show"]);

const verbs = new Set<string>(VERBS);
const topLevelCommands = new Set<string>(TOP_LEVEL_COMMANDS);

/** The last hyphenated word of a name: `mappings` for `code-mappings`. */
function lastWord(name: string): string {
  return name.split("-").at(-1) ?? name;
}

/** Why a top-level route breaks the noun rule, or `undefined` if it follows it. */
function topLevelProblem(name: string, target: unknown): string | undefined {
  if (isCommand(target)) {
    return topLevelCommands.has(name)
      ? undefined
      : `\`${name}\` is a top-level command: move it under a noun group and add a hidden top-level alias`;
  }
  if (
    !pluralize.isSingular(lastWord(name)) &&
    !(name in PLURAL_GROUP_EXCEPTIONS)
  ) {
    return `\`${name}\` is a plural group: name it \`${pluralize.singular(name)}\``;
  }
  return;
}

/** Why a command's name breaks the verb rule, or `undefined` if it follows it. */
function commandNameProblem(path: string, name: string): string | undefined {
  const first = name.split("-")[0] ?? name;
  if (
    verbs.has(first) ||
    pluralize.isPlural(lastWord(name)) ||
    path in COMMAND_NAME_EXCEPTIONS
  ) {
    return;
  }
  const synonym = VERB_SYNONYMS[first];
  return synonym
    ? `\`${path}\`: use \`${synonym}\` instead of \`${first}\``
    : `\`${path}\`: name it after a verb in VERBS or a plural noun (src/lib/command-vocabulary.ts)`;
}

const topLevelProblems = root
  .getAllEntries()
  .filter((entry) => !entry.hidden)
  .map((entry) => ({
    name: entry.name.original,
    problem: topLevelProblem(entry.name.original, entry.target),
  }))
  .filter(({ problem }) => problem !== undefined);

// Top-level commands are checked by `topLevelProblem`.
const commandNameProblems = commands
  .filter(({ path }) => path.includes(" "))
  .map(({ path, name }) => ({
    name: path,
    problem: commandNameProblem(path, name),
  }))
  .filter(({ problem }) => problem !== undefined);

const nounVerbProblems = [...topLevelProblems, ...commandNameProblems];

describe("noun-verb command names", () => {
  test("every word list is in use", () => {
    const visibleTopLevel = new Map(
      root
        .getAllEntries()
        .filter((entry) => !entry.hidden)
        .map((entry) => [entry.name.original, entry.target]),
    );
    const paths = new Set(commands.map(({ path }) => path));
    expect({
      topLevelCommands: TOP_LEVEL_COMMANDS.filter(
        (name) => !isCommand(visibleTopLevel.get(name)),
      ),
      pluralGroups: Object.keys(PLURAL_GROUP_EXCEPTIONS).filter(
        (name) => !isRouteMap(visibleTopLevel.get(name)),
      ),
      commandNames: Object.keys(COMMAND_NAME_EXCEPTIONS).filter(
        (path) => !paths.has(path),
      ),
      verbs: VERBS.filter(
        (verb) =>
          !commands.some(({ name }) => (name.split("-")[0] ?? name) === verb),
      ),
    }).toEqual({
      topLevelCommands: [],
      pluralGroups: [],
      commandNames: [],
      verbs: [],
    });
  });

  test("no verb in VERBS is a synonym of another", () => {
    expect(VERBS.filter((verb) => verb in VERB_SYNONYMS)).toEqual([]);
  });

  test("top-level groups are singular nouns, and commands end in a verb or a plural noun", () => {
    expect(
      nounVerbProblems
        .filter(({ name }) => !PENDING_RENAMES.has(name))
        .map(({ problem }) => problem),
    ).toEqual([]);
  });

  test("each pending rename still breaks the rule", () => {
    const broken = new Set(nounVerbProblems.map(({ name }) => name));
    expect([...PENDING_RENAMES].filter((name) => !broken.has(name))).toEqual(
      [],
    );
  });
});
