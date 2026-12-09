/**
 * Shared flow for the commands that change the status of one or more
 * issues: `issue resolve`, `issue unresolve`, and `issue archive`.
 */

import { stringifyUnknown } from "../../lib/errors.js";
import type { IssueArgument } from "../../lib/issue-arguments.js";
import { logger } from "../../lib/logger.js";
import {
  mapIssueArgsConcurrently,
  type ResolvedIssueResult,
  resolveIssue,
} from "./utils.js";

const log = logger.withTag("issue.status");

/** What a status command emits: the updated issues, and how many were asked for. */
export type IssueStatusUpdates<T> = {
  readonly updated: readonly T[];
  readonly requestedCount: number;
};

/**
 * Resolve each issue and update its status, with the shared issue-batch
 * concurrency. An issue that fails is logged as a warning; when every issue
 * fails, the first issue's error is thrown.
 *
 * @param issueArgs - The issues, parsed
 * @param cwd - Working directory, for issue resolution
 * @param command - The subcommand, for recovery hints
 * @param update - Updates one resolved issue
 */
export async function updateIssues<T>(
  issueArgs: readonly IssueArgument[],
  cwd: string,
  command: string,
  update: (resolved: ResolvedIssueResult) => Promise<T>,
): Promise<IssueStatusUpdates<T>> {
  const updated = await mapIssueArgsConcurrently(
    issueArgs,
    async (issueArg: IssueArgument) =>
      await update(await resolveIssue({ issueArg, cwd, command })),
    (issueArg, reason) => {
      log.warn(
        `Failed to ${command} issue ${issueArg.text}: ${stringifyUnknown(reason)}`,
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
  transform: (entry: T) => unknown,
): unknown {
  const [first] = data.updated;
  if (data.requestedCount <= 1 && first !== undefined) {
    return transform(first);
  }
  return data.updated.map(transform);
}

/** Human output for a status command: one block per updated issue. */
export function formatIssueUpdates<T>(
  data: IssueStatusUpdates<T>,
  format: (entry: T) => string,
): string {
  return data.updated.map(format).join("\n\n");
}
