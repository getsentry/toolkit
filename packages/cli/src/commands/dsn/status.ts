/**
 * sentry dsn enable / sentry dsn disable
 *
 * Turn a client key (DSN) on or off.
 */

import type { SentryContext } from "../../context.js";
import { DsnKeyOutputSchema } from "../../generated/output-schemas/dsn.js";
import { sentry } from "../../lib/app-identity.js";
import { buildCommand } from "../../lib/command.js";
import { formatDsnKey } from "../../lib/formatters/dsn.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import type { DsnKeyOutput } from "../../output-schemas/dsn.js";
import {
  type DsnKeyArguments,
  dsnKeyPositional,
  updateDsnKey,
} from "./arguments.js";

type StatusFlags = { readonly json: boolean; readonly fields?: string[] };

/** `dsn enable` when `active`, else `dsn disable`. */
function buildStatusCommand(active: boolean) {
  const verb = active ? "enable" : "disable";
  const usageHint = () => sentry`dsn ${verb} <org>/<project>/<key>`;
  return buildCommand({
    docs: {
      brief: active ? "Enable a DSN" : "Disable a DSN",
      fullDescription:
        (active
          ? "Turn a disabled client key (DSN) back on, so Sentry accepts events sent with it again.\n\n"
          : "Turn off a client key (DSN), so Sentry rejects events sent with it. `dsn enable` turns it back on.\n\n") +
        "Name the key by its ID, its name, or its public DSN, as `dsn list` " +
        "prints it: `<org>/<project>/<key>`, or `<key>` alone in a project " +
        "the CLI detects.\n\n" +
        "Needs the project:write scope.",
      examples: [
        {
          description: active
            ? "Enable the key named Staging"
            : "Disable the key named Staging",
          run: `dsn ${verb} my-org/my-project/Staging`,
        },
        {
          description: active
            ? "Enable a key, naming it by its DSN"
            : "Disable a key, naming it by its DSN",
          run: `dsn ${verb} https://0123456789abcdef0123456789abcdef@o1.ingest.sentry.io/42`,
        },
      ],
    },
    output: {
      human: (key: DsnKeyOutput) =>
        formatDsnKey(key, active ? "DSN enabled" : "DSN disabled"),
      schema: DsnKeyOutputSchema,
    },
    parameters: {
      positional: dsnKeyPositional({
        command: `dsn ${verb}`,
        usageHint,
        placeholder: "org/project/key",
        brief:
          "[<org>/<project>/]<key-id-or-name> or <dsn> - Key ID, name, or public DSN",
      }),
      flags: {},
    },
    async *func(
      this: SentryContext,
      _flags: StatusFlags,
      target: DsnKeyArguments<undefined>,
    ) {
      yield new CommandOutput<DsnKeyOutput>(
        await updateDsnKey(await target.resolved, { isActive: active }),
      );
    },
  });
}

export const enableCommand = buildStatusCommand(true);
export const disableCommand = buildStatusCommand(false);
