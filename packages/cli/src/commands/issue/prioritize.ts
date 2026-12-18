/**
 * sentry issue prioritize
 *
 * Set the priority of one or more issues. Mirrors the priority picker in the
 * Sentry web UI.
 */

import type { SentryContext } from "../../context.js";
import { IssueUpdateOutputSchema } from "../../generated/output-schemas/issue.js";
import { updateIssue } from "../../lib/api-client.js";
import { sentry } from "../../lib/app-identity.js";
import { buildCommand } from "../../lib/command.js";
import { ValidationError } from "../../lib/errors.js";
import { formatIssueDetails, muted } from "../../lib/formatters/index.js";
import { filterFieldsIfSet } from "../../lib/formatters/json.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { logger } from "../../lib/logger.js";
import type { SentryIssue } from "../../types/index.js";
import { ISSUE_PRIORITIES, type IssuePriority } from "../../types/sentry.js";
import {
  type IssuesWithValueArguments,
  issuesWithValuePositional,
} from "./positional.js";
import {
  formatIssueUpdates,
  type IssueStatusUpdates,
  jsonTransformIssueUpdates,
  REASON_FLAG,
  updateIssues,
} from "./status-update.js";

const log = logger.withTag("issue.prioritize");

type PriorityFlags = {
  readonly json: boolean;
  readonly fields?: string[];
  readonly reason?: string;
};

/**
 * Parse a priority argument, case-insensitively.
 *
 * @throws {ValidationError} When it is not one of {@link ISSUE_PRIORITIES}
 */
function parsePriority(raw: string): IssuePriority {
  const priority = ISSUE_PRIORITIES.find(
    (value) => value === raw.trim().toLowerCase(),
  );
  if (!priority) {
    throw new ValidationError(
      `Unknown priority '${raw}'. Use one of: ${ISSUE_PRIORITIES.join(", ")}.`,
      "priority",
    );
  }
  return priority;
}

function formatPrioritized(issue: SentryIssue): string {
  return `${muted(`Priority set to ${issue.priority ?? "unknown"}`)}\n\n${formatIssueDetails(issue)}`;
}

const usageHint = () =>
  sentry`issue prioritize <issue> [<issue>...] <priority>`;

export const prioritizeCommand = buildCommand({
  docs: {
    brief: "Set the priority of one or more issues",
    fullDescription:
      "Set the priority of issues to high, medium, or low. The last argument is the priority.\n\n" +
      "Sentry stops changing the priority of an issue automatically once you set it.",
    examples: [
      {
        description: "Raise an issue to high priority",
        run: "issue prioritize CLI-G5 high",
      },
      {
        description: "Lower several issues",
        run: "issue prioritize CLI-G5 CLI-G6 low",
      },
      {
        description: "Set the priority and say why in a comment on the issue",
        run: 'issue prioritize CLI-G5 high --reason "Blocks checkout"',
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
    schema: IssueUpdateOutputSchema,
  },
  parameters: {
    positional: issuesWithValuePositional({
      placeholder: "issue priority",
      brief: `One or more issue IDs, or quoted search text, then the priority: ${ISSUE_PRIORITIES.join(", ")}`,
      usageHint,
      value: { label: "Priority", parse: parsePriority },
    }),
    flags: { reason: REASON_FLAG },
  },
  async *func(
    this: SentryContext,
    flags: PriorityFlags,
    args: IssuesWithValueArguments<IssuePriority>,
  ) {
    const { issues, value: priority } = await args.resolved;
    const result = await updateIssues(
      issues,
      this.cwd,
      "priority",
      async ({ org, issue }) => {
        const updated = await updateIssue(
          issue.id,
          { priority },
          { orgSlug: org },
        );
        log.debug(`Set ${updated.shortId} to ${priority} priority`);
        return updated;
      },
      flags.reason,
    );
    yield new CommandOutput(result);
  },
});
