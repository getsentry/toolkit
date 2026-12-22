/**
 * The short form of `local run --session`: one plain word before the apps,
 * as in `run web --app api='...'` or `run web -- npm run dev`.
 */

import { ValidationError } from "../../lib/errors.js";

/** A session name that works in `@local/<session>`; `./dev.sh` is a command. */
const SESSION_NAME_RE = /^\w[\w.-]*$/;

type RunArguments = { session?: string | undefined; command: string[] };

/**
 * Tell a session name apart from the command. The parser drops the `--`, so
 * its place comes from `argv`: every word after the first `--` is an
 * argument. Library calls have no `argv`, and no `--`.
 */
export function splitSessionArgument(
  args: string[],
  argv: readonly string[] | undefined,
  { hasApps, session }: { hasApps: boolean; session: string | undefined },
): RunArguments {
  const separator = argv?.indexOf("--") ?? -1;
  const afterCount = argv && separator !== -1 ? argv.length - separator - 1 : 0;
  const [word = "", ...others] = args.slice(0, args.length - afterCount);
  const command = args.slice(args.length - afterCount);
  // `run ./dev.sh -- --port 3000`: an option can't be a command, so the word
  // before it is.
  const first = command[0];
  const namesSession = hasApps
    ? first === undefined
    : first !== undefined && !first.startsWith("-");
  if (others.length > 0 || !SESSION_NAME_RE.test(word) || !namesSession) {
    return { session, command: args };
  }
  if (session !== undefined) {
    throw new ValidationError(
      `Name the session once: ${word} or --session ${session}.${hasApps ? "" : ` If ${word} is part of the command, put it after --.`}`,
      "session",
    );
  }
  return { session: word, command };
}
