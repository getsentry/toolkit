/**
 * sentry token create
 *
 * Create an org auth token (`org:ci`) and print its value. Sentry only
 * returns the value in the create response.
 */

import { inlineCode, text } from "@sentry/toolkit-core/markdown";
import type { SentryContext } from "../../context.js";
import { TokenCreateOutputSchema } from "../../generated/output-schemas/token.js";
import { createOrgAuthToken } from "../../lib/api-client.js";
import { buildCommand } from "../../lib/command.js";
import { ORG_TARGET } from "../../lib/completion-target.js";
import { selectAccountForOrg } from "../../lib/db/auth.js";
import { mdKvTable, renderMarkdown } from "../../lib/formatters/markdown.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { DRY_RUN_ALIASES, DRY_RUN_FLAG } from "../../lib/mutate-command.js";
import {
  type BoundPositional,
  boundPositional,
} from "../../lib/positional-parse.js";
import {
  ID_KINDS,
  type OrgNameInput,
  parseOrgNameInput,
} from "../../lib/id-arguments.js";
import { resolveOrgInput } from "../../lib/target-positional.js";
import type { OrgAuthToken } from "../../types/index.js";
import {
  CREATE_SCOPES,
  ensureTokenScopes,
  explainTokenForbidden,
} from "./shared.js";
import { sentry } from "../../lib/app-identity.js";

const usageHint = () => sentry`token create [<org>/]<name>`;

type CreateFlags = {
  readonly "dry-run": boolean;
  readonly json: boolean;
  readonly fields?: string[];
};

type CreateResult =
  | { dryRun: true; org: string; name: string }
  | (OrgAuthToken & { dryRun?: false; org: string });

/** A token name bound to the organization where it will be created. */
type TokenCreateTarget = BoundPositional<
  OrgNameInput,
  { readonly name: string; readonly org: string }
>;

function formatTokenCreated(result: CreateResult): string {
  if (result.dryRun) {
    return renderMarkdown(
      `Would create org auth token ${inlineCode(result.name)} in **${text(result.org)}**. (dry run)`,
    );
  }
  const rows: [string, string][] = [
    ["Name", text(result.name)],
    ["ID", result.id],
    ["Scopes", result.scopes.join(", ")],
  ];
  const summary = renderMarkdown(
    `## Org auth token created in ${text(result.org)}\n\n${mdKvTable(rows)}`,
  );
  // Print the one-time secret raw, on its own line: the table hard-wraps
  // long cells, and a rendered code span pads it with spaces that a copy
  // would pick up.
  return result.token ? `${summary}\n\nToken:\n\n${result.token}` : summary;
}

export const createCommand = buildCommand({
  docs: {
    brief: "Create an org auth token",
    fullDescription:
      "Create an org auth token with the org:ci scope, for uploading source maps, " +
      "debug files, and releases from CI.\n\n" +
      "The token value is printed once. Sentry doesn't store it, so save it now.\n\n" +
      "Use `org/name` to pick the org: everything before the first `/` is the org " +
      "slug. Add the org when the name itself contains a `/`.\n\n" +
      "Needs a CLI login (`sentry auth login`). If your login predates org auth " +
      "token support, the first run asks you to re-authorize (interactive runs " +
      "only; skipped with --json). A coding agent gets an approval URL to pass " +
      "on to its user instead.",
    examples: [
      {
        description: "Create a token (auto-detect org)",
        run: "token create github-actions",
      },
      {
        description: "Create a token in a specific org",
        run: "token create my-org/github-actions",
      },
      {
        description: "Output as JSON, including the token value",
        run: "token create my-org/github-actions --json",
      },
    ],
  },
  output: {
    human: formatTokenCreated,
    schema: TokenCreateOutputSchema,
  },
  parameters: {
    positional: {
      kind: "tuple",
      parameters: [
        {
          placeholder: "org/name",
          brief: "[<org>/]<name> - Name of the new token",
          parse: boundPositional(
            ORG_TARGET,
            (raw) => parseOrgNameInput(raw, ID_KINDS.newToken, usageHint()),
            async ({ name, ...input }, context: SentryContext) => {
              const { org } = await resolveOrgInput(
                input,
                context.cwd,
                usageHint(),
              );
              return { name, org };
            },
          ),
        },
      ],
    },
    flags: {
      "dry-run": DRY_RUN_FLAG,
    },
    aliases: { ...DRY_RUN_ALIASES },
  },
  async *func(
    this: SentryContext,
    flags: CreateFlags,
    target: TokenCreateTarget,
  ) {
    const { name, org } = await target.resolved;

    if (flags["dry-run"]) {
      yield new CommandOutput<CreateResult>({ dryRun: true, org, name });
      return { hint: "Dry run — no token was created." };
    }

    selectAccountForOrg(org);
    const scopeMissing = await ensureTokenScopes(
      CREATE_SCOPES,
      "Creating an org auth token",
    );

    let token: OrgAuthToken;
    try {
      token = await createOrgAuthToken(org, name);
    } catch (error) {
      throw explainTokenForbidden(error, CREATE_SCOPES, scopeMissing);
    }

    yield new CommandOutput<CreateResult>({ ...token, org });
    return {
      hint: "Save the token now. Sentry can't show it again.",
    };
  },
});
