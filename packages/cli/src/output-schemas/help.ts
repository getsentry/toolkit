/**
 * Output schema of `sentry help`: one of four shapes, depending on the
 * argument. Without one, the whole command tree; for a group, the group and
 * its commands; for a command, that command; for a path that matches
 * nothing, the error and its suggestions.
 */

import {
  array,
  boolean,
  description,
  object,
  optional,
  picklist,
  pipe,
  record,
  string,
  union,
  unknown,
} from "valibot";

/** A command's flag, as `help` describes it. */
const HelpCommandFlagSchema = object({
  name: string(),
  brief: string(),
  kind: picklist(["boolean", "parsed", "enum"]),
  default: optional(unknown()),
  optional: boolean(),
  /** Repeatable; a string also splits each value on that separator. */
  variadic: union([boolean(), string()]),
  hidden: boolean(),
  inlineOnly: optional(boolean()),
});

/** A command's positional parameter. */
const HelpPositionalSchema = object({
  placeholder: string(),
  brief: string(),
  optional: boolean(),
  variadic: boolean(),
  syntax: optional(string()),
});

/** A field of a command's JSON output. */
const HelpJsonFieldSchema = object({
  name: string(),
  type: string(),
  description: optional(string()),
  optional: boolean(),
});

/** One command: what `sentry help <command>` writes. */
const HelpCommandSchema = object({
  path: pipe(
    string(),
    description("A command's full path, starting with the program name"),
  ),
  brief: pipe(
    string(),
    description("One-line description of the command or group"),
  ),
  fullDescription: pipe(
    optional(string()),
    description("A command's full description"),
  ),
  flags: pipe(
    array(HelpCommandFlagSchema),
    description(
      "A command's flags: name, brief, kind, default and whether it's optional, variadic or hidden",
    ),
  ),
  positional: pipe(
    string(),
    description("A command's positional parameters as usage text"),
  ),
  positionals: pipe(
    array(HelpPositionalSchema),
    description(
      "A command's positional parameters: placeholder, brief, and whether each is optional or variadic",
    ),
  ),
  aliases: pipe(
    record(string(), string()),
    description("A command's short flag aliases, mapped to their flag names"),
  ),
  examples: pipe(
    array(string()),
    description("A command's example invocations"),
  ),
  jsonFields: pipe(
    optional(array(HelpJsonFieldSchema)),
    description(
      "The fields of a command's --json output: name, type, description and whether it's optional",
    ),
  ),
  destructive: pipe(
    optional(boolean()),
    description("Present when the command is destructive or irreversible"),
  ),
});

/** A group and its commands: what `sentry help <group>` writes. */
const HelpGroupSchema = object({
  name: pipe(string(), description("A group's name, such as `issue`")),
  brief: pipe(
    string(),
    description("One-line description of the command or group"),
  ),
  commands: pipe(
    array(HelpCommandSchema),
    description("A group's commands, each described as for one command"),
  ),
});

/** The whole command tree: what `sentry help` writes. */
const HelpTreeSchema = object({
  routes: pipe(
    array(HelpGroupSchema),
    description(
      "Without a command: every group and standalone command, with its commands",
    ),
  ),
  envVars: pipe(
    array(
      object({
        name: string(),
        brief: string(),
        description: string(),
        example: optional(string()),
        defaultValue: optional(string()),
      }),
    ),
    description(
      "Without a command: the environment variables the CLI reads, with their descriptions, examples and defaults",
    ),
  ),
  flags: pipe(
    array(
      object({
        long: string(),
        short: optional(string()),
        description: string(),
      }),
    ),
    description(
      "Without a command: the flags every command takes (long, short, description). For a command: its own flags (name, brief, kind, default, optional, variadic, hidden)",
    ),
  ),
});

/** A path that matches no command: written with a non-zero exit code. */
const HelpNotFoundSchema = object({
  error: pipe(
    string(),
    description(
      "When the path matches no command: `Command not found: <path>`",
    ),
  ),
  suggestions: pipe(
    optional(array(string())),
    description("When the path matches no command: up to 3 close matches"),
  ),
});

/**
 * `help`: the command tree without an argument, a group for a group's
 * name, one command for a command's path, or the error for a path that
 * matches nothing.
 */
export const HelpOutputSchema = union([
  HelpTreeSchema,
  HelpGroupSchema,
  HelpCommandSchema,
  HelpNotFoundSchema,
]);
