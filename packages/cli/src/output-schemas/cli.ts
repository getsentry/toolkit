/**
 * Output schemas of the `sentry cli` commands.
 */

import {
  array,
  boolean,
  description,
  looseObject,
  nullable,
  number,
  object,
  optional,
  picklist,
  pipe,
  string,
  union,
} from "valibot";

/** `cli completion`: the shell script itself. */
export const CliCompletionOutputSchema = pipe(
  string(),
  description("The completion script for the shell"),
);

/** An on/off preference: `on`, `off`, or null when unset. */
const onOff = (about: string) =>
  pipe(nullable(picklist(["on", "off"])), description(about));

/** A string default, or null when unset. */
const nullableText = (about: string) =>
  pipe(nullable(string()), description(about));

/** `cli defaults`: every default after the change, and what changed. */
export const CliDefaultsOutputSchema = object({
  action: pipe(
    picklist(["show", "set", "clear", "clear-all"]),
    description("What the command did: show, set, clear or clear-all"),
  ),
  defaults: pipe(
    looseObject({
      organization: nullableText("Default organization slug"),
      project: nullableText("Default project slug"),
      url: nullableText("Default Sentry URL"),
      headers: nullableText("Custom HTTP headers for a self-hosted proxy"),
      "ca-cert": nullableText("Path to a PEM file of custom CA certificates"),
      telemetry: onOff("Telemetry preference"),
      "agent-skills": onOff("Agent skills install preference"),
      graphics: onOff("Graphics preference"),
      tips: onOff("Tips preference"),
    }),
    description("Every default after the command, null when unset"),
  ),
  telemetryEffective: pipe(
    optional(object({ enabled: boolean(), source: string() })),
    description(
      "Whether telemetry is on, counting environment variables, and why",
    ),
  ),
  changed: pipe(
    optional(
      object({
        key: string(),
        previousValue: nullable(union([string(), boolean()])),
        newValue: nullable(union([string(), boolean()])),
      }),
    ),
    description("The default set or cleared, with its old and new value"),
  ),
});

/** `cli feedback`. */
export const CliFeedbackOutputSchema = object({
  sent: pipe(boolean(), description("Whether the feedback was sent")),
  message: pipe(string(), description("The feedback sent")),
});

/** One problem `cli fix` found. */
export const CliFixIssueSchema = object({
  category: pipe(
    picklist(["ownership", "permission", "schema"]),
    description("Kind of problem: ownership, permission or schema"),
  ),
  description: pipe(string(), description("The problem")),
  repaired: pipe(
    optional(boolean()),
    description("Whether the repair worked; absent when not attempted"),
  ),
  repairMessage: pipe(
    optional(string()),
    description("What the repair did, or why it failed"),
  ),
});

/** `cli fix`. */
export const CliFixOutputSchema = object({
  dbPath: pipe(string(), description("Path of the CLI's database")),
  schemaVersion: pipe(
    number(),
    description("Database schema version expected"),
  ),
  dryRun: pipe(boolean(), description("Whether repairs were skipped")),
  issues: pipe(
    array(CliFixIssueSchema),
    description("Every problem found, with its repair"),
  ),
  repairFailed: pipe(
    boolean(),
    description("Whether at least one repair failed"),
  ),
  instructions: pipe(
    optional(string()),
    description("What to do by hand when a repair isn't possible"),
  ),
});

/** `cli import`. */
export const CliImportOutputSchema = object({
  imported: pipe(boolean(), description("Whether the import ran")),
  stored: pipe(
    object({
      token: boolean(),
      url: boolean(),
      org: boolean(),
      project: boolean(),
    }),
    description("Which settings were stored: token, url, org and project"),
  ),
  tokenValid: pipe(
    optional(boolean()),
    description(
      "Whether the token worked against the API; absent if not checked",
    ),
  ),
  user: pipe(
    optional(
      object({
        name: optional(string()),
        email: optional(string()),
        username: optional(string()),
      }),
    ),
    description("The token's user, when it was checked"),
  ),
  warnings: pipe(array(string()), description("Warnings from the import")),
});

/** `cli setup`. */
export const CliSetupOutputSchema = object({
  messages: pipe(array(string()), description("What setup did, step by step")),
  warnings: pipe(
    array(string()),
    description("Best-effort steps that failed without stopping setup"),
  ),
  freshInstall: pipe(
    boolean(),
    description("Whether a new binary was installed"),
  ),
  binaryPath: pipe(string(), description("Path of the installed binary")),
  version: pipe(string(), description("CLI version")),
});

/** `cli uninstall`. */
export const CliUninstallOutputSchema = object({
  removed: pipe(array(string()), description("What was removed")),
  skipped: pipe(array(string()), description("What wasn't there to remove")),
  failed: pipe(
    array(object({ label: string(), error: string() })),
    description("What couldn't be removed, with the error"),
  ),
  dryRun: pipe(boolean(), description("Whether nothing was removed")),
});

/** `cli upgrade`. */
export const CliUpgradeOutputSchema = object({
  action: pipe(
    picklist(["upgraded", "downgraded", "up-to-date", "checked"]),
    description("What happened: upgraded, downgraded, up-to-date or checked"),
  ),
  currentVersion: pipe(string(), description("Version before the upgrade")),
  targetVersion: pipe(
    string(),
    description("Version installed, or the latest one available"),
  ),
  channel: pipe(
    picklist(["stable", "nightly"]),
    description("Release channel: stable or nightly"),
  ),
  method: pipe(string(), description("How the CLI is installed")),
  forced: pipe(boolean(), description("Whether --force was passed")),
  offline: pipe(
    optional(boolean()),
    description("Whether the upgrade used the cached release, offline"),
  ),
  warnings: pipe(optional(array(string())), description("Warnings")),
  restoredDatabase: pipe(
    optional(string()),
    description("`cli upgrade undo`: the version whose database was restored"),
  ),
  changelog: pipe(
    optional(
      object({
        fromVersion: string(),
        toVersion: string(),
        sections: array(
          object({
            category: picklist(["features", "fixes", "performance"]),
            markdown: string(),
          }),
        ),
        totalItems: number(),
        truncated: boolean(),
        originalCount: number(),
      }),
    ),
    description(
      "Changes between the two versions; absent offline or when the fetch failed",
    ),
  ),
});
