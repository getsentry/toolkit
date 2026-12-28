/**
 * sentry issue unresolve (aliased: reopen)
 *
 * Move one or more issues back to the "unresolved" state. Inverse of
 * `issue resolve`.
 */

import type { SentryContext } from "../../context.js";
import { IssueUpdateOutputSchema } from "../../generated/output-schemas/issue.js";
import { updateIssueStatus } from "../../lib/api-client.js";
import { sentry } from "../../lib/app-identity.js";
import { buildCommand } from "../../lib/command.js";
import { formatIssueDetails, muted } from "../../lib/formatters/index.js";
import { filterFieldsIfSet } from "../../lib/formatters/json.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { logger } from "../../lib/logger.js";
import type { SentryIssue } from "../../types/index.js";
import { type IssuesArguments, issuesPositional } from "./positional.js";
import {
  formatIssueUpdates,
  type IssueStatusUpdates,
  jsonTransformIssueUpdates,
  REASON_FLAG,
  updateIssues,
} from "./status-update.js";

const log = logger.withTag("issue.unresolve");

const COMMAND = "unresolve";

type UnresolveFlags = {
  readonly json: boolean;
  readonly fields?: string[];
  readonly reason?: string;
};

function formatUnresolved(issue: SentryIssue): string {
  return `${muted("Reopened")}\n\n${formatIssueDetails(issue)}`;
}

const usageHint = () => sentry`issue unresolve <issue> [<issue>...]`;

export const unresolveCommand = buildCommand({
  docs: {
    brief: "Reopen one or more resolved issues",
    fullDescription:
      "Mark issues as unresolved. Inverse of `sentry issue resolve`.",
    examples: [
      {
        description: "Reopen a resolved issue",
        run: "issue unresolve CLI-G5",
      },
      {
        description: "Reopen several issues",
        run: "issue unresolve CLI-G5 CLI-G6 CLI-G7",
      },
      {
        description: "`reopen` is an alias for `unresolve`",
        run: "issue reopen CLI-G5",
      },
      {
        description: "Reopen an issue in an explicit organization",
        run: "issue unresolve my-org/CLI-G5",
      },
      {
        description: "Reopen and say why in a comment on the issue",
        run: 'issue reopen CLI-G5 --reason "Still happening on 2.4.0"',
      },
    ],
  },
  output: {
    human: (data: IssueStatusUpdates<SentryIssue>) =>
      formatIssueUpdates(data, formatUnresolved),
    jsonTransform: (data: IssueStatusUpdates<SentryIssue>, fields?: string[]) =>
      jsonTransformIssueUpdates(data, (issue) =>
        filterFieldsIfSet(issue, fields),
      ),
    schema: IssueUpdateOutputSchema,
  },
  parameters: {
    positional: issuesPositional({
      brief: "One or more issue IDs, or quoted search text",
      usageHint,
      distinct: true,
    }),
    flags: { reason: REASON_FLAG },
  },
  async *func(
    this: SentryContext,
    flags: UnresolveFlags,
    issues: IssuesArguments,
  ) {
    const result = await updateIssues(
      await issues.resolved,
      this.cwd,
      COMMAND,
      async ({ org, issue }) => {
        const updated = await updateIssueStatus(issue.id, "unresolved", {
          orgSlug: org,
        });
        log.debug(`Reopened ${updated.shortId}`);
        return updated;
      },
      flags.reason,
    );
    yield new CommandOutput(result);
  },
});
