/**
 * sentry dsn rename
 *
 * Rename a client key (DSN).
 */

import type { SentryContext } from "../../context.js";
import { DsnKeyOutputSchema } from "../../generated/output-schemas/dsn.js";
import { sentry } from "../../lib/app-identity.js";
import { buildCommand } from "../../lib/command.js";
import { ValidationError } from "../../lib/errors.js";
import { formatDsnKey } from "../../lib/formatters/dsn.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import type { DsnKeyOutput } from "../../output-schemas/dsn.js";
import {
  type DsnKeyArguments,
  dsnKeyPositional,
  updateDsnKey,
} from "./arguments.js";

const usageHint = () => sentry`dsn rename <org>/<project>/<key> <new-name>`;

type RenameFlags = { readonly json: boolean; readonly fields?: string[] };

/**
 * Parse a new key name.
 *
 * @throws {ValidationError} For a blank name
 */
function parseName(value: string): string {
  const name = value.trim();
  if (name === "") {
    throw new ValidationError("The new key name can't be blank.", "name");
  }
  return name;
}

export const renameCommand = buildCommand({
  docs: {
    brief: "Rename a DSN",
    fullDescription:
      "Rename a client key (DSN). The DSN itself doesn't change.\n\n" +
      "Name the key by its ID, its name, or its public DSN, as `dsn list` " +
      "prints it: `<org>/<project>/<key>`, or `<key>` alone in a project the " +
      "CLI detects, then the new name. The key ID is the DSN's public key, " +
      "the part before `@`. For a key name with a slash, pass the project " +
      "first: `<org>/<project> 'EU/Prod' Production`.\n\n" +
      "Needs the project:write scope.",
    examples: [
      {
        description: "Rename the key named Default",
        run: "dsn rename my-org/my-project/Default Production",
      },
      {
        description: "Rename a key, naming it by its DSN",
        run: "dsn rename https://0123456789abcdef0123456789abcdef@o1.ingest.sentry.io/42 Production",
      },
    ],
  },
  output: {
    human: (key: DsnKeyOutput) => formatDsnKey(key, "DSN renamed"),
    schema: DsnKeyOutputSchema,
  },
  parameters: {
    positional: dsnKeyPositional({
      command: "dsn rename",
      usageHint,
      placeholder: "org/project/key new-name",
      brief:
        "[<org>/<project>/]<key-id-or-name> or <dsn>, then the key's new name",
      value: { label: "New key name", parse: parseName },
    }),
    flags: {},
  },
  async *func(
    this: SentryContext,
    _flags: RenameFlags,
    target: DsnKeyArguments<string>,
  ) {
    const resolved = await target.resolved;
    yield new CommandOutput<DsnKeyOutput>(
      await updateDsnKey(resolved, { name: resolved.value }),
    );
  },
});
