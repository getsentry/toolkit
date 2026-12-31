/**
 * sentry issue view
 *
 * View detailed information about one or more Sentry issues.
 */

import type { SentryContext } from "../../context.js";
import {
  getLatestEvent,
  ISSUE_RELATION_TYPES,
  type IssueRelationType,
  listReplayIdsForIssue,
  parseIssueRelationTypes,
} from "../../lib/api-client.js";
import { sentry } from "../../lib/app-identity.js";
import { spansFlag } from "../../lib/arg-parsing.js";
import { openInBrowser } from "../../lib/browser.js";
import { buildCommand } from "../../lib/command.js";
import { choiceListParser } from "../../lib/completion-target.js";
import { stringifyUnknown } from "../../lib/errors.js";
import { plainSafeMuted } from "../../lib/formatters/human.js";
import {
  formatIssueView,
  jsonTransformIssueView,
  type SingleIssueViewData,
} from "../../lib/formatters/issue.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import {
  type IssueArgument,
  issueArgumentInHint,
} from "../../lib/issue-arguments.js";
import {
  applyFreshFlag,
  FRESH_ALIASES,
  FRESH_FLAG,
} from "../../lib/list-command.js";
import { logger } from "../../lib/logger.js";
import { serverOf } from "../../lib/org-server.js";
import { resolveEffectiveOrg } from "../../lib/region.js";
import {
  collectReplayIds,
  getReplayIdFromEvent,
} from "../../lib/replay-search.js";
import { getSpanTreeLines } from "../../lib/span-tree.js";
import type { SentryEvent } from "../../types/index.js";
import {
  ISSUE_FORMATS_HELP,
  type IssuesArguments,
  issuesPositional,
} from "./positional.js";
import { mapIssueArgsConcurrently, resolveIssue } from "./utils.js";
import {
  fetchIssueContext,
  fetchRelatedIssues,
  isRequested,
} from "../../lib/view-context.js";
import { IssueViewOutputSchema } from "../../generated/output-schemas/issue.js";

const log = logger.withTag("issue.view");

/** Usage hint for a missing issue */
const usageHint = () => sentry`issue view <issue> [<issue>...]`;

/**
 * The `event explore` command that charts an error issue's events and users, or
 * undefined for other issue types: their events are not in the errors
 * dataset, so the chart would be all zeros.
 */
function issueChartCommand({ org, issue }: SingleIssueViewData) {
  const project = issue.project?.slug;
  if (!(org && project && issue.shortId)) {
    return;
  }
  // Servers that predate issue categories only have error issues.
  if ((issue.issueCategory ?? "error") !== "error") {
    return;
  }
  return sentry`event explore ${org}/${project} -q issue:${issue.shortId} -F "count()" -F "count_unique(user)" --period 14d --time-series 4h`;
}

/** Maximum browser tabs opened without an explicit safety override. */
export const MAX_WEB_ISSUES = 5;

type ViewFlags = {
  readonly json: boolean;
  readonly web: boolean;
  readonly force: boolean;
  readonly spans: number;
  readonly fresh: boolean;
  readonly fields?: string[];
  /** SDK callers pass the string form, which Stricli has not parsed. */
  readonly related?: readonly IssueRelationType[] | string;
};

/**
 * The relation types to look up: those of `--related`, or every type when
 * `--fields` names the related issues.
 *
 * @returns `undefined` when the output has no related issues
 */
function resolveRelationTypes({
  json,
  fields,
  related,
}: ViewFlags): readonly IssueRelationType[] | undefined {
  const types =
    typeof related === "string" ? parseIssueRelationTypes(related) : related;
  // An empty `--fields` filters nothing out.
  if (!(json && fields?.length)) {
    return types;
  }
  return isRequested(fields, "relatedIssues")
    ? (types ?? ISSUE_RELATION_TYPES)
    : undefined;
}

/**
 * Try to fetch the latest event for an issue.
 * Returns undefined if the fetch fails (non-blocking).
 *
 * @param orgSlug - Organization slug for API routing
 * @param issueId - Issue ID (numeric)
 */
async function tryGetLatestEvent(
  orgSlug: string,
  issueId: string,
): Promise<SentryEvent | undefined> {
  try {
    return await getLatestEvent(orgSlug, issueId);
  } catch (error) {
    log.debug("Failed to fetch latest event for issue", error);
    return;
  }
}

/**
 * Try to fetch replay IDs related to an issue.
 * Returns an empty array if the fetch fails (non-blocking).
 */
async function tryListReplayIdsForIssue(
  orgSlug: string,
  issueId: string,
): Promise<string[]> {
  try {
    return await listReplayIdsForIssue(orgSlug, issueId);
  } catch (error) {
    log.debug("Failed to fetch replay IDs for issue", error);
    return [];
  }
}

async function buildIssueSpanData(
  orgSlug: string | undefined,
  event: SentryEvent | undefined,
  spans: number,
): Promise<Pick<SingleIssueViewData, "spanTreeLines" | "trace">> {
  const spanTreeResult =
    orgSlug && event && spans > 0
      ? await getSpanTreeLines(orgSlug, event, spans)
      : undefined;

  if (spanTreeResult) {
    const trace =
      spanTreeResult.success && spanTreeResult.traceId
        ? { traceId: spanTreeResult.traceId, spans: spanTreeResult.spans ?? [] }
        : null;
    return { trace, spanTreeLines: spanTreeResult.lines };
  }
  if (!orgSlug) {
    return {
      trace: null,
      spanTreeLines: [
        plainSafeMuted("\nOrganization context required to fetch span tree."),
      ],
    };
  }
  if (!event) {
    return {
      trace: null,
      spanTreeLines: [
        plainSafeMuted("\nCould not fetch event to display span tree."),
      ],
    };
  }
  return { trace: null };
}

/** Issue-scoped data fetched alongside (or after) the issue itself. */
type IssueDetails = Pick<
  SingleIssueViewData,
  "replayIds" | "spanTreeLines" | "trace"
> & {
  /** Latest event, or `undefined` when it could not be fetched. */
  event: SentryEvent | undefined;
};

/**
 * Fetch the latest event, related replays, and optional span tree for an issue.
 *
 * The span tree only depends on the latest event, so its trace request starts
 * as soon as the event arrives instead of also waiting on the replay lookup.
 * Never rejects: every request is best-effort.
 *
 * @param orgSlug - Organization slug, or `undefined` when no org is known
 * @param issueId - Numeric issue ID
 * @param spans - Span tree depth (`0` skips the trace request)
 */
async function fetchIssueDetails(
  orgSlug: string | undefined,
  issueId: string,
  spans: number,
): Promise<IssueDetails> {
  if (!orgSlug) {
    return {
      event: undefined,
      replayIds: [],
      ...(await buildIssueSpanData(undefined, undefined, spans)),
    };
  }

  const [{ event, spanData }, relatedReplayIds] = await Promise.all([
    tryGetLatestEvent(orgSlug, issueId).then(async (latest) => ({
      event: latest,
      spanData: await buildIssueSpanData(orgSlug, latest, spans),
    })),
    tryListReplayIdsForIssue(orgSlug, issueId),
  ]);
  const replayIds = collectReplayIds([
    event ? getReplayIdFromEvent(event) : undefined,
    ...relatedReplayIds,
  ]);
  return { event, replayIds, ...spanData };
}

/** Issue details started before the issue itself resolved. */
type PrefetchedIssueDetails = {
  /** Org slug the requests were sent to */
  org: string;
  /** Numeric issue ID the requests were sent for */
  issueId: string;
  /** In-flight details; never rejects */
  details: Promise<IssueDetails>;
};

/**
 * Start the latest-event, replay, and trace requests before the issue resolves
 * when the argument already names the org and numeric ID (`org/123456789`).
 *
 * Otherwise `issue view org/123` runs issue → latest event → trace strictly in
 * series. On high-latency connections that waterfall takes seconds and trips
 * Sentry's Consecutive HTTP detector (CLI-3F5). Other argument forms need the
 * issue response to learn the numeric ID. Pasted URLs are skipped too: their
 * server is only applied once `resolveIssue` runs.
 *
 * @param issueArg - Parsed issue argument
 * @param spans - Span tree depth (`0` skips the trace request)
 */
async function prefetchIssueDetails(
  { parsed, baseUrl }: IssueArgument,
  spans: number,
): Promise<PrefetchedIssueDetails | undefined> {
  if (parsed.type !== "explicit-org-numeric" || baseUrl) {
    return;
  }
  const org = await resolveEffectiveOrg(parsed.org);
  return {
    org,
    issueId: parsed.numericId,
    details: fetchIssueDetails(org, parsed.numericId, spans),
  };
}

/**
 * Resolve one issue and attach latest event, replays, optional span tree, the
 * context that `fields` names, and the issues related by `relationTypes`.
 */
async function buildSingleIssueViewData(
  issueArg: IssueArgument,
  cwd: string,
  {
    spans,
    fields,
    relationTypes,
  }: Omit<FetchMultipleIssueViewsOptions, "issueArgs" | "cwd">,
): Promise<SingleIssueViewData> {
  const prefetched = await prefetchIssueDetails(issueArg, spans);
  const { org: orgSlug, issue } = await resolveIssue({
    issueArg,
    cwd,
    command: "view",
  });

  // A merged issue resolves to a different ID than the one requested, so the
  // prefetched details would belong to the old issue.
  const [{ event, ...details }, context, related] = await Promise.all([
    prefetched?.org === orgSlug && prefetched.issueId === issue.id
      ? prefetched.details
      : fetchIssueDetails(orgSlug, issue.id, spans),
    orgSlug ? fetchIssueContext(orgSlug, issue.id, fields) : {},
    relationTypes && fetchRelatedIssues(orgSlug, issue.id, relationTypes),
  ]);

  return {
    org: orgSlug,
    issue,
    event: event ?? null,
    ...details,
    ...context,
    ...related,
  };
}

/** Options for fetching multiple issues in parallel */
type FetchMultipleIssueViewsOptions = {
  /** Issue identifiers from the command line, parsed */
  issueArgs: readonly IssueArgument[];
  /** Working directory for DSN / project detection */
  cwd: string;
  /** Span tree depth (`0` skips the fetch) */
  spans: number;
  /** JSON `--fields`; the context lookups run only for fields it names */
  fields?: readonly string[] | undefined;
  /** Relation types to find related issues by; `undefined` skips the lookup */
  relationTypes?: readonly IssueRelationType[] | undefined;
};

/**
 * Fetch multiple issues with bounded concurrency, collecting successes
 * and warning on failures.
 *
 * Uses the shared issue-batch concurrency limit to avoid overwhelming the API
 * when agents paste dozens of IDs.
 *
 * When all fetches fail, re-throws the error from the primary (first) issue.
 */
export function fetchMultipleIssueViews(
  options: FetchMultipleIssueViewsOptions,
): Promise<SingleIssueViewData[]> {
  const { issueArgs, cwd, ...fetchOptions } = options;
  return mapIssueArgsConcurrently(
    issueArgs,
    (issueArg) => buildSingleIssueViewData(issueArg, cwd, fetchOptions),
    (issueArg, reason) => {
      log.warn(
        `Failed to fetch issue ${issueArg.text}: ${stringifyUnknown(reason)}`,
      );
    },
  );
}

/**
 * Resolve and open issue browser pages, respecting the tab safety limit.
 *
 * @param issueArgs - Issue identifiers, parsed
 * @param cwd - Working directory for issue resolution
 * @param force - Whether to bypass {@link MAX_WEB_ISSUES}
 */
async function openIssuesInBrowser(
  issueArgs: readonly IssueArgument[],
  cwd: string,
  force: boolean,
): Promise<void> {
  const argsToOpen = force ? issueArgs : issueArgs.slice(0, MAX_WEB_ISSUES);
  if (argsToOpen.length < issueArgs.length) {
    log.warn(
      `Opening the first ${MAX_WEB_ISSUES} of ${issueArgs.length} issues. Use --force to open all.`,
    );
  }

  const issues = await mapIssueArgsConcurrently(
    argsToOpen,
    async (issueArg) => await resolveIssue({ issueArg, cwd, command: "view" }),
    (issueArg, reason) => {
      log.warn(
        `Failed to open issue ${issueArg.text}: ${stringifyUnknown(reason)}`,
      );
    },
  );

  for (const { issue } of issues) {
    // oxlint-disable-next-line no-await-in-loop -- opens browser tabs one at a time, in order
    await openInBrowser(issue.permalink, "issue");
  }
}

export const viewCommand = buildCommand({
  supportsLocal: true,
  docs: {
    brief: "View details of one or more issues",
    fullDescription:
      "View detailed information about Sentry issues by ID or short ID. " +
      "The latest event is automatically included for full context.\n\n" +
      "With --json, naming seer or externalIssues in --fields adds the issue's " +
      "existing Seer analysis (it never starts a run) or tickets linked through " +
      "Sentry Apps. They are fetched only when named.\n\n" +
      "With --related, up to 10 related issues of each type are added:\n" +
      "  similar_stacktrace  Similar stack trace, in the same project\n" +
      "  same_trace          Errors in the same trace, in any project\n" +
      "  contributing        The errors behind a metric issue\n" +
      "  same_title          Same title in the same project, in the last 14 days\n" +
      "  same_supergroup     Same root cause according to Seer, in any project\n\n" +
      ISSUE_FORMATS_HELP +
      "\n\n" +
      "Full short IDs use SENTRY_ORG, .sentryclirc, or 'sentry cli defaults' for the org.\n" +
      "Without a configured org, the CLI uses a matching DSN or searches accessible orgs.\n\n" +
      "Multiple issue IDs can be passed as separate arguments or newline-separated\n" +
      "within a single argument (handy when piping from other commands).\n" +
      `With --web, up to ${MAX_WEB_ISSUES} issues open by default; pass --force to open all.\n\n` +
      "In multi-project mode (after 'issue list'), use alias-suffix format (e.g., 'f-g' " +
      "where 'f' is the project alias shown in the list).",
    examples: [
      { description: "View an issue", run: "issue view FRONT-ABC" },
      {
        description: "View the most recent issue",
        run: "issue view @latest",
      },
      {
        description: "View the most recent issue in Sentry Local (no login)",
        run: "issue view @local/@latest",
      },
      {
        description:
          "Find the one issue whose title or message matches the text",
        run: 'issue view "Network request failed"',
      },
      {
        description: "View several issues (space-separated, not commas)",
        run: "issue view FRONT-ABC BACK-2",
      },
      {
        description: "Select an organization explicitly",
        run: "issue view my-org/FRONT-ABC",
      },
      {
        description:
          'Use a GitHub-style identifier (the "#" replaces the final slash)',
        run: "issue view my-org/my-project#FRONT-ABC",
      },
      {
        description: "Check for duplicates and other related issues",
        run: "issue view FRONT-ABC --related",
      },
      {
        description: "Check only for some types of related issues",
        run: "issue view FRONT-ABC --related=similar_stacktrace,same_title",
      },
      {
        description: "Open issues in the browser (up to 5 tabs by default)",
        run: "issue view FRONT-ABC BACK-2 -w",
      },
      {
        description: "Allow more than 5 browser tabs",
        run: "issue view FRONT-ABC BACK-2 API-3 WEB-4 IOS-5 OPS-6 -w --force",
      },
      {
        description: "Get the issue's existing Seer root cause as JSON",
        run: "issue view FRONT-ABC --json --fields shortId,seer",
      },
      {
        description:
          "Full JSON (issue fields + latest event + trace/replay context)",
        run: "issue view FRONT-ABC --json",
      },
      {
        description: "Select top-level fields to keep output small",
        run: "issue view FRONT-ABC --json --fields shortId,title,culprit,count,userCount,permalink",
      },
      {
        description:
          "Select fields from the latest event instead of the whole event",
        run: "issue view FRONT-ABC --json --fields event.id,event.title,event.dateCreated",
      },
      {
        description: "Extract the request URL and method from the latest event",
        run: "issue view FRONT-ABC --json | jq '.event.entries[] | select(.type == \"request\") | .data | {url, method}'",
      },
      {
        description:
          "Extract the exception type and value from the latest event",
        run: "issue view FRONT-ABC --json | jq '.event.entries[] | select(.type == \"exception\") | .data.values[0] | {type, value}'",
      },
    ],
  },
  output: {
    human: formatIssueView,
    jsonTransform: jsonTransformIssueView,
    schema: IssueViewOutputSchema,
  },
  parameters: {
    positional: issuesPositional({
      brief: "One or more issue IDs, or quoted search text",
      usageHint: usageHint,
      distinct: true,
    }),
    flags: {
      web: {
        kind: "boolean",
        brief: "Open in browser",
        default: false,
      },
      force: {
        kind: "boolean",
        brief: `Allow --web to open more than ${MAX_WEB_ISSUES} issues`,
        default: false,
      },
      ...spansFlag,
      related: {
        kind: "parsed",
        parse: choiceListParser(ISSUE_RELATION_TYPES, parseIssueRelationTypes),
        brief:
          "Add related issues, such as duplicates. Attach types with = to check only those: --related=similar_stacktrace,same_title",
        placeholder: "types",
        optional: true,
        inlineOnly: true,
      },
      fresh: FRESH_FLAG,
    },
    aliases: { ...FRESH_ALIASES, w: "web" },
  },
  async *func(this: SentryContext, flags: ViewFlags, issues: IssuesArguments) {
    applyFreshFlag(flags);
    const { cwd } = this;

    // Never empty: the positional requires an issue
    const issueArgs = await issues.resolved;
    const [primary] = issueArgs;
    const primaryArg = primary && issueArgumentInHint(primary);

    if (flags.web) {
      await openIssuesInBrowser(issueArgs, cwd, flags.force);
      return;
    }

    const views = await fetchMultipleIssueViews({
      issueArgs,
      cwd,
      spans: flags.spans,
      fields: flags.json ? flags.fields : undefined,
      relationTypes: resolveRelationTypes(flags),
    });
    if (flags.json) {
      for (const { issue, relatedIssuesError } of views) {
        if (relatedIssuesError) {
          log.warn(
            `Could not load issues related to ${issue.shortId}: ${relatedIssuesError}`,
          );
        }
      }
    }

    yield new CommandOutput({
      issues: views,
      requestedCount: issueArgs.length,
    });
    const local = views.find(({ org }) => !serverOf(org).sentryIssues);
    if (local) {
      const events = sentry`issue events ${local.org}/${local.issue.id}`;
      const note = serverOf(local.org).issuesNote;
      return {
        hint: `Tip: Use '${events}' to list its events.${note ? `\n${note}` : ""}`,
      };
    }
    const tips = [
      `Tip: Use '${sentry`issue explain ${primaryArg}`}' for AI root cause analysis`,
    ];
    const [view] = views;
    const chartCommand = views.length === 1 && view && issueChartCommand(view);
    if (chartCommand) {
      tips.push(`Tip: Chart its events and users with '${chartCommand}'`);
    }
    return { hint: tips.join("\n") };
  },
});
