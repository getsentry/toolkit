/**
 * sentry issue assign / sentry issue unassign
 *
 * Assign one or more issues to a user or team, or clear their assignee.
 * Mirrors the assignee picker in the Sentry web UI.
 */

import type { SentryContext } from "../../context.js";
import { getCurrentUser, updateIssue } from "../../lib/api-client.js";
import { sentry } from "../../lib/app-identity.js";
import { buildCommand } from "../../lib/command.js";
import { parseOwner } from "../../lib/completion-target.js";
import { ValidationError } from "../../lib/errors.js";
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

const log = logger.withTag("issue.assign");

/** The `--to` value that names the logged-in user. */
const SELF_ASSIGNEE = "me";

type AssignFlags = {
  readonly json: boolean;
  readonly fields?: string[];
  readonly to: string;
  readonly reason?: string;
};

type UnassignFlags = {
  readonly json: boolean;
  readonly fields?: string[];
  readonly reason?: string;
};

/**
 * The `assignedTo` value for a `--to` argument. `me` becomes the logged-in
 * user's ID; every other form goes to Sentry as typed, which resolves user
 * IDs, usernames, emails, and `team:<id>` or `team:<name>`.
 *
 * @param to - The `--to` value
 * @throws {ValidationError} When the value is blank
 */
async function resolveAssignee(to: string): Promise<string> {
  const assignee = to.trim();
  if (!assignee) {
    throw new ValidationError(
      "Pass an assignee to --to, or use 'issue unassign' to clear it.",
      "to",
    );
  }
  if (assignee.toLowerCase() !== SELF_ASSIGNEE) {
    return assignee;
  }
  const user = await getCurrentUser();
  return `user:${user.id}`;
}

/** JSON for `issue assign` and `issue unassign`: the updated issues. */
function jsonTransform(
  data: IssueStatusUpdates<SentryIssue>,
  fields?: string[],
): unknown {
  return jsonTransformIssueUpdates(data, (issue) =>
    filterFieldsIfSet(issue, fields),
  );
}

function formatAssigned(issue: SentryIssue): string {
  const assignee = issue.assignedTo?.name ?? "nobody";
  return `${muted(`Assigned to ${assignee}`)}\n\n${formatIssueDetails(issue)}`;
}

function formatUnassigned(issue: SentryIssue): string {
  return `${muted("Unassigned")}\n\n${formatIssueDetails(issue)}`;
}

const assignUsageHint = () =>
  sentry`issue assign <issue> [<issue>...] --to <assignee>`;
const unassignUsageHint = () => sentry`issue unassign <issue> [<issue>...]`;

export const assignCommand = buildCommand({
  docs: {
    brief: "Assign one or more issues to a user or team",
    fullDescription:
      "Assign issues to a user or team.\n\n" +
      "Assignee (--to):\n" +
      `  ${SELF_ASSIGNEE}                 You (the logged-in user)\n` +
      "  <username> | <email> A member of the organization\n" +
      "  user:<id>          A user by ID\n" +
      "  team:<id>          A team by ID (tab completes cached teams)\n" +
      "  team:<name>        A team by name\n\n" +
      "Use `sentry issue unassign` to clear the assignee.",
    examples: [
      {
        description: "Assign an issue to yourself",
        run: "issue assign CLI-G5 --to me",
      },
      {
        description: "Assign several issues to a teammate by email",
        run: "issue assign CLI-G5 CLI-G6 --to jane@example.com",
      },
      {
        description: "Assign an issue to a team",
        run: "issue assign CLI-G5 --to team:123",
      },
      {
        description: "Assign and say why in a comment on the issue",
        run: 'issue assign CLI-G5 --to me --reason "Taking this one during on-call"',
      },
    ],
  },
  output: {
    human: (data: IssueStatusUpdates<SentryIssue>) =>
      formatIssueUpdates(data, formatAssigned),
    jsonTransform,
  },
  parameters: {
    positional: issuesPositional({
      brief: "One or more issue IDs, or quoted search text",
      usageHint: assignUsageHint,
      distinct: true,
    }),
    flags: {
      to: {
        kind: "parsed",
        parse: parseOwner,
        brief: `Assignee: ${SELF_ASSIGNEE}, a username or email, user:<id>, team:<id>, or team:<name>`,
      },
      reason: REASON_FLAG,
    },
    aliases: { t: "to" },
  },
  async *func(
    this: SentryContext,
    flags: AssignFlags,
    issues: IssuesArguments,
  ) {
    const issueArgs = await issues.resolved;
    const assignedTo = await resolveAssignee(flags.to);
    const result = await updateIssues(
      issueArgs,
      this.cwd,
      "assign",
      async ({ org, issue }) => {
        const updated = await updateIssue(
          issue.id,
          { assignedTo },
          { orgSlug: org },
        );
        log.debug(`Assigned ${updated.shortId} to ${assignedTo}`);
        return updated;
      },
      flags.reason,
    );
    yield new CommandOutput(result);
  },
});

export const unassignCommand = buildCommand({
  docs: {
    brief: "Clear the assignee of one or more issues",
    fullDescription:
      "Remove the assignee from issues. Inverse of `sentry issue assign`.",
    examples: [
      { description: "Unassign an issue", run: "issue unassign CLI-G5" },
      {
        description: "Unassign several issues",
        run: "issue unassign CLI-G5 CLI-G6",
      },
    ],
  },
  output: {
    human: (data: IssueStatusUpdates<SentryIssue>) =>
      formatIssueUpdates(data, formatUnassigned),
    jsonTransform,
  },
  parameters: {
    positional: issuesPositional({
      brief: "One or more issue IDs, or quoted search text",
      usageHint: unassignUsageHint,
      distinct: true,
    }),
    flags: { reason: REASON_FLAG },
  },
  async *func(
    this: SentryContext,
    flags: UnassignFlags,
    issues: IssuesArguments,
  ) {
    const result = await updateIssues(
      await issues.resolved,
      this.cwd,
      "unassign",
      async ({ org, issue }) => {
        const updated = await updateIssue(
          issue.id,
          { assignedTo: "" },
          { orgSlug: org },
        );
        log.debug(`Unassigned ${updated.shortId}`);
        return updated;
      },
      flags.reason,
    );
    yield new CommandOutput(result);
  },
});
