/**
 * sentry issue comment
 *
 * Post a comment (note) to an issue's activity feed.
 */

import { text as escapeText } from "@sentry/toolkit-core/markdown";
import type { SentryContext } from "../../context.js";
import { createIssueNote, type IssueNote } from "../../lib/api-client.js";
import { buildCommand } from "../../lib/command.js";
import { parseText } from "../../lib/completion-target.js";
import { ValidationError } from "../../lib/errors.js";
import { mdKvTable, renderMarkdown } from "../../lib/formatters/markdown.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import {
  type IssueTarget,
  issueParameter,
  requireIssueArgument,
} from "./positional.js";
import { resolveIssue } from "./utils.js";
import { IssueCommentOutputSchema } from "../../generated/output-schemas/issue.js";
import type { IssueCommentOutput } from "../../output-schemas/issue.js";

const COMMAND = "comment";

type CommentFlags = {
  readonly json: boolean;
  readonly fields?: string[];
};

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
      "Quote the comment so the shell passes it as one argument.",
    examples: [
      {
        description: "Record a finding on an issue",
        run: 'issue comment CLI-G5 "Started after the 2.4.0 deploy"',
      },
      {
        description: "Comment on the most recent issue",
        run: 'issue comment @latest "Looking into this"',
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
    positional: {
      kind: "tuple",
      parameters: [
        issueParameter({ command: COMMAND }),
        {
          placeholder: "text",
          brief: "The comment, posted as is",
          parse: parseText,
        },
      ],
    },
  },
  async *func(
    this: SentryContext,
    _flags: CommentFlags,
    target: IssueTarget,
    text: string,
  ) {
    if (!text.trim()) {
      throw new ValidationError("The comment is empty.", "text");
    }
    const issueArg = requireIssueArgument(target.parsed, { command: COMMAND });
    // Resolved here, not with `target.resolved`: recovery hints keep the text
    const { org, issue } = await resolveIssue({
      issueArg,
      cwd: this.cwd,
      command: COMMAND,
      trailingArgs: [text],
    });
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
