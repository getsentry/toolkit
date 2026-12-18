/**
 * Shared flow for the commands that change one or more issues:
 * `issue resolve`, `issue unresolve`, `issue archive`, `issue assign`,
 * `issue unassign`, and `issue prioritize`. Each can also post a `--reason`
 * comment on the issues it changed.
 */

import { createIssueNote, isDuplicateNoteError } from "../../lib/api-client.js";
import { parseText } from "../../lib/completion-target.js";
import { stringifyUnknown } from "../../lib/errors.js";
import { muted } from "../../lib/formatters/index.js";
import type { IssueArgument } from "../../lib/issue-arguments.js";
import { logger } from "../../lib/logger.js";
import {
  mapIssueArgsConcurrently,
  type ResolvedIssueResult,
  resolveIssue,
} from "./utils.js";

const log = logger.withTag("issue.status");

/** What happened to the `--reason` comment on one issue. */
export type ReasonComment = {
  /**
   * `posted`; `already_present` when Sentry refused it because the user
   * already posted the same text on the issue; `not_posted` when it failed.
   */
  readonly status: "posted" | "already_present" | "not_posted";
  /** The comment text */
  readonly text: string;
  /** Why the comment was not posted; null otherwise */
  readonly error: string | null;
};

/** An updated issue, with its `--reason` comment when one was given. */
export type WithReasonComment<T> = T & {
  readonly reasonComment?: ReasonComment;
};

/** What a status command emits: the updated issues, and how many were asked for. */
export type IssueStatusUpdates<T> = {
  readonly updated: readonly WithReasonComment<T>[];
  readonly requestedCount: number;
};

/** `--reason`: a comment to post on each issue the command changed. */
export const REASON_FLAG = {
  kind: "parsed",
  parse: parseText,
  brief: "Comment to post on the activity of each issue that changed",
  optional: true,
} as const;

/**
 * Post the `--reason` comment on an issue that was already changed. A failed
 * comment does not undo or fail the change, so it is reported, not thrown.
 */
async function postReasonComment(
  org: string,
  issueId: string,
  text: string,
): Promise<ReasonComment> {
  try {
    await createIssueNote(org, issueId, text);
    return { status: "posted", text, error: null };
  } catch (error) {
    if (isDuplicateNoteError(error)) {
      return { status: "already_present", text, error: null };
    }
    return { status: "not_posted", text, error: stringifyUnknown(error) };
  }
}

/**
 * Resolve each issue and update it, with the shared issue-batch concurrency.
 * An issue that fails is logged as a warning; when every issue fails, the
 * first issue's error is thrown. With a reason, each updated issue also gets
 * the reason as a comment.
 *
 * @param issueArgs - The issues, parsed
 * @param cwd - Working directory, for issue resolution
 * @param command - The subcommand, for recovery hints
 * @param update - Updates one resolved issue
 * @param reason - Comment to post on each updated issue (`--reason`)
 */
export async function updateIssues<T extends object>(
  issueArgs: readonly IssueArgument[],
  cwd: string,
  command: string,
  update: (resolved: ResolvedIssueResult) => Promise<T>,
  reason?: string,
): Promise<IssueStatusUpdates<T>> {
  const updated = await mapIssueArgsConcurrently(
    issueArgs,
    async (issueArg: IssueArgument): Promise<WithReasonComment<T>> => {
      const resolved = await resolveIssue({ issueArg, cwd, command });
      const result = await update(resolved);
      if (!reason) {
        return result;
      }
      const reasonComment = await postReasonComment(
        resolved.org,
        resolved.issue.id,
        reason,
      );
      if (reasonComment.error) {
        log.warn(
          `Updated issue ${resolved.issue.shortId}, but its comment was not posted: ${reasonComment.error}`,
        );
      }
      return { ...result, reasonComment };
    },
    (issueArg, failure) => {
      log.warn(
        `Failed to ${command} issue ${issueArg.text}: ${stringifyUnknown(failure)}`,
      );
    },
  );
  return { updated, requestedCount: issueArgs.length };
}

/**
 * JSON for a status command. One requested issue keeps the flat-object
 * shape; several always give an array, even after partial failures.
 */
export function jsonTransformIssueUpdates<T>(
  data: IssueStatusUpdates<T>,
  transform: (entry: WithReasonComment<T>) => unknown,
): unknown {
  const [first] = data.updated;
  if (data.requestedCount <= 1 && first !== undefined) {
    return transform(first);
  }
  return data.updated.map(transform);
}

/** The human line for a `--reason` comment, or "" without one. */
function formatReasonComment(comment: ReasonComment | undefined): string {
  switch (comment?.status) {
    case "posted":
      return `\n\n${muted("Comment posted")}`;
    case "already_present":
      return `\n\n${muted("Comment already on the issue")}`;
    case "not_posted":
      return `\n\n${muted(`Comment not posted: ${comment.error ?? "unknown error"}`)}`;
    default:
      return "";
  }
}

/** Human output for a status command: one block per updated issue. */
export function formatIssueUpdates<T>(
  data: IssueStatusUpdates<T>,
  format: (entry: T) => string,
): string {
  return data.updated
    .map((entry) => format(entry) + formatReasonComment(entry.reasonComment))
    .join("\n\n");
}
