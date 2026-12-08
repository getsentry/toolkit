/**
 * sentry issue priority
 *
 * Set the priority of one or more issues. Mirrors the priority picker in the
 * Sentry web UI.
 */

import type { SentryContext } from "../../context.js";
import { updateIssue } from "../../lib/api-client.js";
import { sentry } from "../../lib/app-identity.js";
import { buildCommand } from "../../lib/command.js";
import { formatIssueDetails, muted } from "../../lib/formatters/index.js";
import { filterFieldsIfSet } from "../../lib/formatters/json.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { logger } from "../../lib/logger.js";
import type { SentryIssue } from "../../types/index.js";
import { ISSUE_PRIORITIES, type IssuePriority } from "../../types/sentry.js";
import { type IssuesArguments, issuesPositional } from "./positional.js";
import {
  formatIssueUpdates,
  type IssueStatusUpdates,
  jsonTransformIssueUpdates,
  REASON_FLAG,
  updateIssues,
} from "./status-update.js";

const log = logger.withTag("issue.priority");

type PriorityFlags = {
  readonly json: boolean;
  readonly fields?: string[];
  readonly to: IssuePriority;
  readonly reason?: string;
};

function formatPrioritized(issue: SentryIssue): string {
  return `${muted(`Priority set to ${issue.priority ?? "unknown"}`)}\n\n${formatIssueDetails(issue)}`;
}

const usageHint = () =>
  sentry`issue priority <issue> [<issue>...] --to <priority>`;

export const priorityCommand = buildCommand({
  docs: {
    brief: "Set the priority of one or more issues",
    fullDescription:
      "Set the priority of issues to high, medium, or low.\n\n" +
      "Sentry stops changing the priority of an issue automatically once you set it.",
    examples: [
      {
        description: "Raise an issue to high priority",
        run: "issue priority CLI-G5 --to high",
      },
      {
        description: "Lower several issues",
        run: "issue priority CLI-G5 CLI-G6 --to low",
      },
      {
        description: "Set the priority and say why in a comment on the issue",
        run: 'issue priority CLI-G5 --to high --reason "Blocks checkout"',
      },
    ],
  },
  output: {
    human: (data: IssueStatusUpdates<SentryIssue>) =>
      formatIssueUpdates(data, formatPrioritized),
    jsonTransform: (data: IssueStatusUpdates<SentryIssue>, fields?: string[]) =>
      jsonTransformIssueUpdates(data, (issue) =>
        filterFieldsIfSet(issue, fields),
      ),
  },
  parameters: {
    positional: issuesPositional({
      brief: "One or more issue IDs, or quoted search text",
      usageHint,
      distinct: true,
    }),
    flags: {
      to: {
        kind: "enum",
        values: ISSUE_PRIORITIES,
        brief: "The new priority",
      },
      reason: REASON_FLAG,
    },
    aliases: { t: "to" },
  },
  async *func(
    this: SentryContext,
    flags: PriorityFlags,
    issues: IssuesArguments,
  ) {
    const result = await updateIssues(
      await issues.resolved,
      this.cwd,
      "priority",
      async ({ org, issue }) => {
        const updated = await updateIssue(
          issue.id,
          { priority: flags.to },
          { orgSlug: org },
        );
        log.debug(`Set ${updated.shortId} to ${flags.to} priority`);
        return updated;
      },
      flags.reason,
    );
    yield new CommandOutput(result);
  },
});
