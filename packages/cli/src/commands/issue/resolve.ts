/**
 * sentry issue resolve
 *
 * Mark one or more issues as resolved, optionally tied to a release, the
 * next release, or a specific commit. Mirrors the "Resolve" dropdown in the
 * Sentry web UI.
 *
 * ## Flow
 *
 * 1. Parse positional issue args (same formats as `issue view`)
 * 2. Parse `--in` spec (static release/next-release vs commit-requiring)
 * 3. Resolve each issue to numeric group ID + org via `resolveIssue`
 * 4. For commit specs, resolve `{commit, repository}` via git + repo cache,
 *    once per org
 * 5. `updateIssueStatus(issueId, "resolved", { statusDetails, orgSlug })`
 * 6. Emit the updated issues
 */

import type { SentryContext } from "../../context.js";
import { IssueResolveOutputSchema } from "../../generated/output-schemas/issue.js";
import {
  parseResolveSpec,
  RESOLVE_COMMIT_EXPLICIT_PREFIX,
  RESOLVE_COMMIT_SENTINEL,
  RESOLVE_NEXT_RELEASE_SENTINEL,
  type ResolveStatusDetails,
  updateIssueStatus,
} from "../../lib/api-client.js";
import { sentry } from "../../lib/app-identity.js";
import { buildCommand } from "../../lib/command.js";
import { choiceParser } from "../../lib/completion-target.js";
import {
  ApiError,
  ISSUE_RESOLVE_FIELD,
  lookupKnownKey,
  ResolutionError,
  validationError,
} from "../../lib/errors.js";
import { formatIssueDetails, muted } from "../../lib/formatters/index.js";
import { filterFieldsIfSet } from "../../lib/formatters/json.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { logger } from "../../lib/logger.js";
import type { SentryIssue } from "../../types/index.js";
import { resolveCommitSpec } from "./resolve-commit-spec.js";
import { type IssuesArguments, issuesPositional } from "./positional.js";
import {
  formatIssueUpdates,
  type IssueStatusUpdates,
  jsonTransformIssueUpdates,
  REASON_FLAG,
  updateIssues,
} from "./status-update.js";

const log = logger.withTag("issue.resolve");

/**
 * Sentry's `code`s for a resolve it rejects (getsentry/sentry#134047), each
 * with the message text that identifies it on servers that don't send codes
 * yet, such as older self-hosted ones.
 */
const RESOLVE_FAILURES = {
  release_not_found: "Unable to find a release with the given version",
  no_releases: "No release data present",
  commit_not_found: "Unable to find the given commit",
  issue_not_manually_resolvable: "Cannot manually resolve",
} as const;

type ResolveFailure = keyof typeof RESOLVE_FAILURES;

/** Which known resolve failure a 400 is: by its `code`, else by its message. */
function resolveFailure(error: ApiError): ResolveFailure | undefined {
  if (lookupKnownKey(RESOLVE_FAILURES, error.code)) {
    return error.code as ResolveFailure;
  }
  const { detail } = error;
  if (!detail) {
    return;
  }
  return (Object.keys(RESOLVE_FAILURES) as ResolveFailure[]).find((failure) =>
    detail.includes(RESOLVE_FAILURES[failure]),
  );
}

/**
 * Turn Sentry's 400s for a `--in` value or an issue it won't resolve into
 * errors that say what to change (CLI-48K). Any other error, including other
 * 400s, is returned unchanged so real CLI bugs stay reported.
 */
function explainResolveError(
  error: unknown,
  org: string,
  shortId: string,
  statusDetails: ResolveStatusDetails | undefined,
): unknown {
  if (!(error instanceof ApiError && error.status === 400)) {
    return error;
  }
  const failure = resolveFailure(error);
  if (
    failure === "release_not_found" &&
    statusDetails &&
    "inRelease" in statusDetails
  ) {
    return new ResolutionError(
      `Release '${statusDetails.inRelease}'`,
      `not found in organization '${org}'`,
      sentry`release list ${org}/`,
      [
        `Create it first with ${sentry`release create ${org}/${statusDetails.inRelease}`}`,
        `Resolve in the next release instead with ${sentry`issue resolve ${shortId} --in @next`}`,
      ],
    );
  }
  if (failure === "no_releases") {
    return validationError(
      `Can't resolve ${shortId} in the next release: its project has no releases in Sentry yet.`,
      [
        sentry`issue resolve ${shortId} --in <version>`,
        sentry`issue resolve ${shortId}`,
      ],
      ISSUE_RESOLVE_FIELD,
    );
  }
  if (
    failure === "commit_not_found" &&
    statusDetails &&
    "inCommit" in statusDetails
  ) {
    const { commit, repository } = statusDetails.inCommit;
    return validationError(
      `Sentry has no commit ${commit} in repository '${repository}'.`,
      [sentry`issue resolve ${shortId} --in <version>`],
      ISSUE_RESOLVE_FIELD,
      "Push the commit and wait for Sentry to receive it, or associate it with a release first.",
    );
  }
  if (failure === "issue_not_manually_resolvable") {
    return validationError(
      `Sentry doesn't let you resolve ${shortId} by hand: it resolves on its own, for example when its monitor recovers.`,
      [sentry`issue archive ${shortId}`],
      ISSUE_RESOLVE_FIELD,
    );
  }
  return error;
}

/** Subcommand name passed to resolveIssue for error-hint construction. */
const COMMAND = "resolve";

type ResolveFlags = {
  readonly json: boolean;
  readonly fields?: string[];
  readonly reason?: string;
  readonly in?: string;
};

/**
 * Wrapped result emitted by the command — carries the `in` spec so the
 * human formatter can surface it ("Resolved in 0.26.1", "Resolved in next
 * release", etc.) without re-parsing.
 */
type ResolveResult = {
  issue: SentryIssue;
  spec: ResolveStatusDetails | null;
};

/**
 * Describe the resolution spec for the human-readable output footer.
 *
 * Exhaustive over {@link ResolveStatusDetails} variants — any future
 * variant added to the union triggers a TypeScript error at the
 * `never`-typed `_exhaustive` assignment, preventing silent
 * misclassification.
 */
function describeSpec(spec: ResolveStatusDetails | null): string {
  if (!spec) {
    return "immediately";
  }
  if ("inRelease" in spec) {
    return `in release '${spec.inRelease}'`;
  }
  if ("inCommit" in spec) {
    return `in commit ${spec.inCommit.commit.slice(0, 12)} (repo '${spec.inCommit.repository}')`;
  }
  if ("inNextRelease" in spec) {
    return "in the next release";
  }
  // Exhaustiveness check — TypeScript will error here if a new variant
  // is added to ResolveStatusDetails without a matching branch above.
  const _exhaustive: never = spec;
  return _exhaustive;
}

function formatResolved(result: ResolveResult): string {
  const { issue, spec } = result;
  const head = `${muted("Resolved")} ${describeSpec(spec)}`;
  return `${head}\n\n${formatIssueDetails(issue)}`;
}

function jsonTransform(
  data: IssueStatusUpdates<ResolveResult>,
  fields?: string[],
) {
  return jsonTransformIssueUpdates(data, (result) =>
    filterFieldsIfSet(
      {
        ...result.issue,
        resolved_in: result.spec ?? undefined,
        reasonComment: result.reasonComment,
      },
      fields,
    ),
  );
}

const usageHint = () => sentry`issue resolve <issue> [<issue>...]`;

export const resolveCommand = buildCommand({
  docs: {
    brief: "Mark one or more issues as resolved",
    fullDescription:
      "Resolve issues, optionally tied to a release or commit.\n\n" +
      "Resolution spec (--in / -i):\n" +
      `  ${RESOLVE_NEXT_RELEASE_SENTINEL}                        Resolve in the next release (tied to HEAD)\n` +
      `  ${RESOLVE_COMMIT_SENTINEL}                      Resolve in the current git HEAD — auto-detects repo\n` +
      `  ${RESOLVE_COMMIT_EXPLICIT_PREFIX}<repo>@<sha>       Resolve in an explicit repo + commit (repo must be registered in Sentry)\n` +
      "  <version>                    Resolve in this specific release (e.g., 0.26.1, spotlight@1.2.3)\n" +
      "  (omitted)                    Resolve immediately (no regression tracking)\n\n" +
      "@commit auto-detection requires a git repository whose 'origin' remote\n" +
      "maps to a Sentry-registered repo. The command errors out clearly if any\n" +
      "part of the detection fails — use the explicit form to override.",
    examples: [
      {
        description: "Resolve immediately (no regression tracking)",
        run: "issue resolve CLI-G5",
      },
      {
        description:
          "Resolve in a specific release (newer releases flag regressions)",
        run: "issue resolve CLI-G5 --in 0.26.1",
      },
      {
        description: "Monorepo-style release versions work too",
        run: "issue resolve CLI-G5 --in spotlight@1.2.3",
      },
      {
        description: "Resolve in the next release",
        run: "issue resolve CLI-G5 --in @next",
      },
      {
        description:
          "Resolve in the current git HEAD (auto-detects the Sentry repo from your origin remote)",
        run: "issue resolve CLI-G5 --in @commit",
      },
      {
        description:
          "Resolve in an explicit commit and repo (no git inspection)",
        run: "issue resolve CLI-G5 --in @commit:getsentry/cli@abc123def",
      },
      {
        description: "Resolve several issues in the same release",
        run: "issue resolve CLI-G5 CLI-G6 CLI-G7 --in 0.26.1",
      },
      {
        description: "Resolve an issue in an explicit organization",
        run: "issue resolve my-org/CLI-G5",
      },
      {
        description: "Resolve and say why in a comment on the issue",
        run: 'issue resolve CLI-G5 --reason "Fixed by the retry change in #123"',
      },
    ],
  },
  output: {
    human: (data: IssueStatusUpdates<ResolveResult>) =>
      formatIssueUpdates(data, formatResolved),
    jsonTransform,
    schema: IssueResolveOutputSchema,
  },
  parameters: {
    positional: issuesPositional({
      brief: "One or more issue IDs, or quoted search text",
      usageHint,
      distinct: true,
    }),
    flags: {
      in: {
        kind: "parsed",
        parse: choiceParser([
          RESOLVE_NEXT_RELEASE_SENTINEL,
          RESOLVE_COMMIT_SENTINEL,
        ]),
        brief: `Resolve in a release, next release, or commit ('<version>' | '${RESOLVE_NEXT_RELEASE_SENTINEL}' | '${RESOLVE_COMMIT_SENTINEL}' | '${RESOLVE_COMMIT_EXPLICIT_PREFIX}<repo>@<sha>')`,
        optional: true,
      },
      reason: REASON_FLAG,
    },
    aliases: {
      i: "in",
    },
  },
  async *func(
    this: SentryContext,
    flags: ResolveFlags,
    issues: IssuesArguments,
  ) {
    const { cwd } = this;
    const parsed = parseResolveSpec(flags.in);

    // Static specs (release / next-release / omitted) are ready to send.
    // Commit specs need git + Sentry-repo lookup before they become a
    // concrete { inCommit: { commit, repository } } payload. The repo is
    // per org, so issues in the same org share one lookup.
    const commitsByOrg = new Map<
      string,
      Promise<{ commit: string; repository: string }>
    >();
    async function statusDetailsFor(
      org: string,
    ): Promise<ResolveStatusDetails | undefined> {
      if (parsed?.kind === "static") {
        return parsed.details;
      }
      if (parsed?.kind !== "commit") {
        return;
      }
      let commit = commitsByOrg.get(org);
      if (!commit) {
        commit = resolveCommitSpec(parsed.spec, org, cwd);
        commitsByOrg.set(org, commit);
      }
      return { inCommit: await commit };
    }

    const result = await updateIssues(
      await issues.resolved,
      cwd,
      COMMAND,
      async ({ org, issue }): Promise<ResolveResult> => {
        const statusDetails = await statusDetailsFor(org);
        const updated = await updateIssueStatus(issue.id, "resolved", {
          statusDetails,
          orgSlug: org,
        }).catch((error: unknown) => {
          throw explainResolveError(error, org, issue.shortId, statusDetails);
        });
        log.debug(
          `Resolved ${updated.shortId} ${describeSpec(statusDetails ?? null)}`,
        );
        return { issue: updated, spec: statusDetails ?? null };
      },
      flags.reason,
    );
    yield new CommandOutput(result);
  },
});
