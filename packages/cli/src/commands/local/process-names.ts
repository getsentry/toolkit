/**
 * Names for the processes of a `sentry local run`.
 *
 * A command written as a Procfile line, `api: npm run dev`, takes the name
 * before the colon, as foreman, honcho, and overmind read a Procfile. Any
 * other command takes its position, `1`, `2`, ..., so it keeps its name across
 * runs of the same command line. `local process restart` and `wait` find a
 * process by this name, the daemon takes a process's envelopes on a URL that
 * ends with it, and captured output carries it as `service.name`.
 */

import { ValidationError } from "../../lib/errors.js";

/**
 * A Procfile line: a name of letters, digits, `_`, or `-`, a colon, then
 * whitespace and the command. The whitespace keeps `C:\app.exe` and URLs
 * from reading as names.
 */
const NAMED_COMMAND_RE = /^([A-Za-z0-9_-]+):\s+(\S[\s\S]*)$/;

/** The name of a run's only command when it is not a Procfile line. */
export const SINGLE_COMMAND_NAME = "1";

/** One process of a run: its name and its shell command line. */
export type NamedCommand = { name: string; command: string };

/** `api: npm run dev` as its name and command, or undefined when unnamed. */
export function parseNamedCommand(arg: string): NamedCommand | undefined {
  const match = NAMED_COMMAND_RE.exec(arg.trim());
  const [, name, command] = match ?? [];
  return name && command ? { name, command: command.trim() } : undefined;
}

/**
 * Name each command: its Procfile name, or its 1-based position. Two
 * commands with one name are an error, since `local process restart` could
 * not tell them apart.
 */
export function nameCommands(args: readonly string[]): NamedCommand[] {
  const named = args.map(
    (arg, index) =>
      parseNamedCommand(arg) ?? { name: String(index + 1), command: arg },
  );
  const seen = new Set<string>();
  for (const { name } of named) {
    if (seen.has(name)) {
      throw new ValidationError(
        `Two commands are named "${name}". Give each command its own name, as in 'api: npm run dev'.`,
        "command",
      );
    }
    seen.add(name);
  }
  return named;
}
