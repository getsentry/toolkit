/**
 * sentry issue assign / sentry issue unassign
 *
 * Assign one or more issues to a user or team, or clear their assignee.
 * Mirrors the assignee picker in the Sentry web UI.
 */

import type { SentryContext } from "../../context.js";
import { IssueUpdateOutputSchema } from "../../generated/output-schemas/issue.js";
import { getCurrentUser, updateIssue } from "../../lib/api-client.js";
import { sentry } from "../../lib/app-identity.js";
import { buildCommand } from "../../lib/command.js";
import { ValidationError } from "../../lib/errors.js";
import { formatIssueDetails, muted } from "../../lib/formatters/index.js";
import { filterFieldsIfSet } from "../../lib/formatters/json.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { logger } from "../../lib/logger.js";
import type { SentryIssue } from "../../types/index.js";
import {
  type IssuesArguments,
  type IssuesWithValueArguments,
  issuesPositional,
  issuesWithValuePositional,
} from "./positional.js";
import {
  formatIssueUpdates,
  type IssueStatusUpdates,
  jsonTransformIssueUpdates,
  REASON_FLAG,
  updateIssues,
} from "./status-update.js";

const log = logger.withTag("issue.assign");

/**
 * The assignee that names the logged-in user. Like the issue selectors
 * (`@latest`), it starts with `@`, so it never clashes with a username.
 */
const SELF_ASSIGNEE = "@me";

type AssignFlags = {
  readonly json: boolean;
  readonly fields?: string[];
  readonly reason?: string;
};

/**
 * Check an assignee argument without side effects. `@me` is the only
 * `@` form; every other form goes to Sentry as typed.
 *
 * @throws {ValidationError} When the assignee is blank or an unknown `@` form
 */
function parseAssignee(raw: string): string {
  const assignee = raw.trim();
  if (!assignee) {
    throw new ValidationError(
      "Pass an assignee, or use 'issue unassign' to clear it.",
      "assignee",
    );
  }
  if (assignee.startsWith("@") && assignee.toLowerCase() !== SELF_ASSIGNEE) {
    throw new ValidationError(
      `Unknown assignee '${assignee}'. Use ${SELF_ASSIGNEE} for yourself, or a username, email, user:<id>, team:<id>, or team:<name>.`,
      "assignee",
    );
  }
  return assignee;
}

/**
 * The `assignedTo` value for an assignee. `@me` becomes the logged-in
 * user's ID; Sentry resolves every other form: user IDs, usernames,
 * emails, and `team:<id>` or `team:<name>`.
 */
async function resolveAssignee(assignee: string): Promise<string> {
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
) {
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
  sentry`issue assign <issue> [<issue>...] <assignee>`;
const unassignUsageHint = () => sentry`issue unassign <issue> [<issue>...]`;

export const assignCommand = buildCommand({
  docs: {
    brief: "Assign one or more issues to a user or team",
    fullDescription:
      "Assign issues to a user or team. The last argument is the assignee.\n\n" +
      "Assignee:\n" +
      `  ${SELF_ASSIGNEE}                 You (the logged-in user)\n` +
      "  <username> | <email> A member of the organization\n" +
      "  user:<id>          A user by ID\n" +
      "  team:<id>          A team by ID\n" +
      "  team:<name>        A team by name\n\n" +
      "Use `sentry issue unassign` to clear the assignee.",
    examples: [
      {
        description: "Assign an issue to yourself",
        run: "issue assign CLI-G5 @me",
      },
      {
        description: "Assign several issues to a teammate by email",
        run: "issue assign CLI-G5 CLI-G6 jane@example.com",
      },
      {
        description: "Assign an issue to a team",
        run: "issue assign CLI-G5 team:123",
      },
      {
        description: "Assign and say why in a comment on the issue",
        run: 'issue assign CLI-G5 @me --reason "Taking this one during on-call"',
      },
    ],
  },
  output: {
    human: (data: IssueStatusUpdates<SentryIssue>) =>
      formatIssueUpdates(data, formatAssigned),
    jsonTransform,
    schema: IssueUpdateOutputSchema,
  },
  parameters: {
    positional: issuesWithValuePositional({
      placeholder: "issue assignee",
      brief: `One or more issue IDs, or quoted search text, then the assignee: ${SELF_ASSIGNEE}, a username or email, user:<id>, team:<id>, or team:<name>`,
      usageHint: assignUsageHint,
      value: { label: "Assignee", parse: parseAssignee },
    }),
    flags: { reason: REASON_FLAG },
  },
  async *func(
    this: SentryContext,
    flags: AssignFlags,
    args: IssuesWithValueArguments<string>,
  ) {
    const { issues, value } = await args.resolved;
    const assignedTo = await resolveAssignee(value);
    const result = await updateIssues(
      issues,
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
    schema: IssueUpdateOutputSchema,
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
    flags: AssignFlags,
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
