/**
 * sentry issue comment
 *
 * Post a comment (note) to an issue's activity feed.
 */

import { text as escapeText } from "@sentry/toolkit-core/markdown";
import type { SentryContext } from "../../context.js";
import { createIssueNote, type IssueNote } from "../../lib/api-client.js";
import { sentry } from "../../lib/app-identity.js";
import { buildCommand } from "../../lib/command.js";
import { ISSUE_TARGET } from "../../lib/completion-target.js";
import { ContextError, ValidationError } from "../../lib/errors.js";
import { mdKvTable, renderMarkdown } from "../../lib/formatters/markdown.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import {
  type IssueArgument,
  parseIssueArgument,
} from "../../lib/issue-arguments.js";
import {
  boundArguments,
  type BoundArguments,
  formatArgs,
  type PositionalArg,
} from "../../lib/positional-parse.js";
import { joinTextWords } from "../../lib/text-positional.js";
import { type ResolvedIssueResult, resolveIssue } from "./utils.js";
import { IssueCommentOutputSchema } from "../../generated/output-schemas/issue.js";
import type { IssueCommentOutput } from "../../output-schemas/issue.js";

const COMMAND = "comment";

type CommentFlags = {
  readonly json: boolean;
  readonly fields?: string[];
};

/** The issue and the comment, parsed. */
type CommentArguments = {
  readonly issue: IssueArgument;
  readonly text: string;
};

const ARGS: readonly PositionalArg[] = [
  { name: "issue" },
  { name: "text", variadic: true },
];
const usageHint = () => sentry`issue ${COMMAND} ${formatArgs(ARGS)}`;

/**
 * Parse `<issue> <text>`: the first argument is the issue, and the words
 * after it are the comment, quoted or not.
 *
 * @throws {ContextError} When the issue or the comment is missing
 * @throws {ValidationError} When the comment is blank
 */
function parseCommentArguments(raw: readonly string[]): CommentArguments {
  const [issue, ...words] = raw;
  if (issue === undefined) {
    throw new ContextError("Issue ID", usageHint(), []);
  }
  if (words.length === 0) {
    throw new ContextError("Comment text", usageHint(), []);
  }
  const text = joinTextWords(words);
  if (!text) {
    throw new ValidationError("The comment is empty.", "text");
  }
  return { issue: parseIssueArgument(issue), text };
}

/** The note's author as one string, or null for a system note. */
function noteAuthor(note: IssueNote): string | null {
  const user = note.user;
  return user?.name || user?.email || user?.username || null;
}

function formatComment(data: IssueCommentOutput): string {
  return renderMarkdown(
    `Comment posted on **${escapeText(data.shortId)}**\n\n` +
      mdKvTable([
        ["Author", escapeText(data.note.author ?? "unknown")],
        ["Comment", escapeText(data.note.text ?? "")],
        ...(data.permalink ? [["Issue", data.permalink] as const] : []),
      ]),
  );
}

export const commentCommand = buildCommand({
  docs: {
    brief: "Add a comment to an issue",
    fullDescription:
      "Post a comment (note) to an issue's activity feed. Everyone in the " +
      "organization can see it, so never post secrets or credentials.\n\n" +
      "The words after the issue are the comment, so quoting is optional. " +
      "Quote a comment that holds shell characters such as # or *, or line breaks.",
    examples: [
      {
        description: "Record a finding on an issue",
        run: 'issue comment CLI-G5 "Started after the 2.4.0 deploy"',
      },
      {
        description: "Comment on the most recent issue, without quotes",
        run: "issue comment @latest Looking into this",
      },
      {
        description: "Get the posted note as JSON",
        run: 'issue comment CLI-G5 "Fixed in #123" --json',
      },
    ],
  },
  output: {
    human: formatComment,
    schema: IssueCommentOutputSchema,
  },
  parameters: {
    positional: boundArguments({
      args: ARGS,
      brief:
        "An issue ID, or quoted search text, then the comment, posted as is",
      kind: ISSUE_TARGET,
      parse: parseCommentArguments,
      resolve: async ({ issue, text }: CommentArguments, context) => ({
        ...(await resolveIssue({
          issueArg: issue,
          cwd: context.cwd,
          command: COMMAND,
          // Recovery hints keep the comment
          trailingArgs: [text],
        })),
        text,
      }),
    }),
  },
  async *func(
    this: SentryContext,
    _flags: CommentFlags,
    args: BoundArguments<
      CommentArguments,
      ResolvedIssueResult & { readonly text: string }
    >,
  ) {
    const { org, issue, text } = await args.resolved;
    const note = await createIssueNote(org, issue.id, text);
    yield new CommandOutput({
      org,
      issueId: issue.id,
      shortId: issue.shortId,
      permalink: issue.permalink ?? null,
      note: {
        // The notes endpoints take `commentId`, which can differ from `id`
        id: String(note.commentId ?? note.id),
        text: note.data?.text ?? text,
        author: noteAuthor(note),
        dateCreated: note.dateCreated ?? null,
      },
    });
  },
});
