/**
 * sentry issue view
 *
 * View detailed information about one or more Sentry issues.
 */

import type { SentryContext } from "../../context.js";
import {
  getIssueEvent,
  getLatestEvent,
  listReplayIdsForIssue,
} from "../../lib/api-client.js";
import { sentry } from "../../lib/app-identity.js";
import { spansFlag } from "../../lib/arg-parsing.js";
import { openInBrowser } from "../../lib/browser.js";
import { buildCommand } from "../../lib/command.js";
import { parseText, textParser } from "../../lib/completion-target.js";
import { stringifyUnknown, ValidationError } from "../../lib/errors.js";
import { plainSafeMuted } from "../../lib/formatters/human.js";
import { validateHexId } from "../../lib/hex-id.js";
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
  EMPTY_EVENT_CONTEXT,
  type EventContext,
  fetchEventContext,
  fetchIssueContext,
  type IssueContext,
} from "./view-context.js";
import { IssueViewOutputSchema } from "../../generated/output-schemas/issue.js";

const log = logger.withTag("issue.view");

/** Usage hint for a missing issue */
const usageHint = () => sentry`issue view <issue> [<issue>...]`;

/** Maximum browser tabs opened without an explicit safety override. */
export const MAX_WEB_ISSUES = 5;

type ViewFlags = {
  readonly json: boolean;
  readonly web: boolean;
  readonly force: boolean;
  readonly spans: number;
  readonly fresh: boolean;
  readonly event?: string;
  readonly package?: readonly string[];
  readonly fields?: string[];
};

/**
 * Fetch the event to show. The latest event is best-effort and `undefined`
 * when it fails; an event the user named with --event must exist.
 *
 * @param orgSlug - Organization slug for API routing
 * @param issueId - Issue ID (numeric)
 * @param eventId - Event named with --event, or `undefined` for the latest
 */
async function getShownEvent(
  orgSlug: string,
  issueId: string,
  eventId: string | undefined,
): Promise<SentryEvent | undefined> {
  if (eventId) {
    return await getIssueEvent(orgSlug, issueId, eventId);
  }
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
> &
  IssueContext &
  EventContext & {
    /** Shown event, or `undefined` when the latest could not be fetched. */
    event: SentryEvent | undefined;
  };

/** What to fetch besides the issue. */
type DetailOptions = {
  /** Span tree depth (`0` skips the trace request) */
  spans: number;
  /** Event named with --event; the latest event otherwise */
  eventId?: string | undefined;
};

/**
 * Fetch the shown event, related replays, span tree, and issue context.
 *
 * The span tree and event context only depend on the event, so their requests
 * start as soon as it arrives instead of also waiting on the replay lookup.
 * Rejects only when the event named with --event cannot be fetched; every
 * other request is best-effort.
 *
 * @param orgSlug - Organization slug, or `undefined` when no org is known
 * @param issueId - Numeric issue ID
 * @param options - Span depth and event selection
 */
async function fetchIssueDetails(
  orgSlug: string | undefined,
  issueId: string,
  { spans, eventId }: DetailOptions,
): Promise<IssueDetails> {
  if (!orgSlug) {
    return {
      event: undefined,
      replayIds: [],
      seer: null,
      externalIssues: [],
      ...EMPTY_EVENT_CONTEXT,
      ...(await buildIssueSpanData(undefined, undefined, spans)),
    };
  }

  const [{ event, spanData, eventContext }, relatedReplayIds, issueContext] =
    await Promise.all([
      getShownEvent(orgSlug, issueId, eventId).then(async (shown) => {
        const [shownSpanData, shownContext] = await Promise.all([
          buildIssueSpanData(orgSlug, shown, spans),
          shown ? fetchEventContext(orgSlug, shown) : EMPTY_EVENT_CONTEXT,
        ]);
        return {
          event: shown,
          spanData: shownSpanData,
          eventContext: shownContext,
        };
      }),
      tryListReplayIdsForIssue(orgSlug, issueId),
      fetchIssueContext(orgSlug, issueId),
    ]);
  const replayIds = collectReplayIds([
    event ? getReplayIdFromEvent(event) : undefined,
    ...relatedReplayIds,
  ]);
  return { event, replayIds, ...spanData, ...issueContext, ...eventContext };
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
 * A named --event is not prefetched: its fetch can reject, and a prefetch
 * that is discarded for a merged issue would leave the rejection unhandled.
 *
 * @param issueArg - Parsed issue argument
 * @param options - Span depth and event selection
 */
async function prefetchIssueDetails(
  { parsed, baseUrl }: IssueArgument,
  options: DetailOptions,
): Promise<PrefetchedIssueDetails | undefined> {
  if (parsed.type !== "explicit-org-numeric" || baseUrl || options.eventId) {
    return;
  }
  const org = await resolveEffectiveOrg(parsed.org);
  return {
    org,
    issueId: parsed.numericId,
    details: fetchIssueDetails(org, parsed.numericId, options),
  };
}

/** What to fetch and show for each issue. */
type ViewOptions = DetailOptions & {
  /** Package names whose versions to show */
  packages?: readonly string[] | undefined;
};

/** Versions of the requested packages, as the event recorded them. */
function pickPackages(
  event: SentryEvent | undefined,
  names: readonly string[] | undefined,
): SingleIssueViewData["packages"] {
  if (!names?.length) {
    return null;
  }
  const recorded = event?.packages ?? {};
  return Object.fromEntries(
    names.map((name) => [
      name,
      Object.hasOwn(recorded, name) ? (recorded[name] ?? null) : null,
    ]),
  );
}

/**
 * Resolve one issue and attach its event, replays, span tree, and context.
 */
async function buildSingleIssueViewData(
  issueArg: IssueArgument,
  cwd: string,
  options: ViewOptions,
): Promise<SingleIssueViewData> {
  const prefetched = await prefetchIssueDetails(issueArg, options);
  const { org: orgSlug, issue } = await resolveIssue({
    issueArg,
    cwd,
    command: "view",
  });

  // A merged issue resolves to a different ID than the one requested, so the
  // prefetched details would belong to the old issue.
  const { event, ...details } =
    prefetched?.org === orgSlug && prefetched.issueId === issue.id
      ? await prefetched.details
      : await fetchIssueDetails(orgSlug, issue.id, options);

  return {
    org: orgSlug,
    issue,
    event: event ?? null,
    eventLabel: options.eventId ? "Event" : "Latest Event",
    packages: pickPackages(event, options.packages),
    ...details,
  };
}

/** Options for fetching multiple issues in parallel */
type FetchMultipleIssueViewsOptions = {
  /** Issue identifiers from the command line, parsed */
  issueArgs: readonly IssueArgument[];
  /** Working directory for DSN / project detection */
  cwd: string;
} & ViewOptions;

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
  const { issueArgs, cwd, ...viewOptions } = options;
  return mapIssueArgsConcurrently(
    issueArgs,
    (issueArg) => buildSingleIssueViewData(issueArg, cwd, viewOptions),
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
    async (issueArg) => {
      const { issue } = await resolveIssue({
        issueArg,
        cwd,
        command: "view",
      });
      return issue;
    },
    (issueArg, reason) => {
      log.warn(
        `Failed to open issue ${issueArg.text}: ${stringifyUnknown(reason)}`,
      );
    },
  );

  for (const issue of issues) {
    // oxlint-disable-next-line no-await-in-loop -- opens browser tabs one at a time, in order
    await openInBrowser(issue.permalink, "issue");
  }
}

export const viewCommand = buildCommand({
  docs: {
    brief: "View details of one or more issues",
    fullDescription:
      "View detailed information about Sentry issues by ID or short ID. " +
      "The latest event is automatically included for full context; " +
      "--event shows another event of the issue instead.\n\n" +
      "The view also includes the issue's existing Seer analysis (it never " +
      "starts a run), tickets linked through Sentry Apps, and, for the " +
      "shown event, the suspect commit, the repository file of its most " +
      "relevant in-app frame, and agent conversations in its trace. A " +
      "lookup that fails is left out.\n\n" +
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
        description: "Open issues in the browser (up to 5 tabs by default)",
        run: "issue view FRONT-ABC BACK-2 -w",
      },
      {
        description: "Allow more than 5 browser tabs",
        run: "issue view FRONT-ABC BACK-2 API-3 WEB-4 IOS-5 OPS-6 -w --force",
      },
      {
        description: "View a specific event of the issue",
        run: "issue view FRONT-ABC --event 4f1c3e3bd2a64ac8a9a1bd23e6d19a6a",
      },
      {
        description: "Show which versions of two packages the event recorded",
        run: "issue view FRONT-ABC --package react --package @sentry/react",
      },
      {
        description: "Get the Seer root cause and suspect commit as JSON",
        run: "issue view FRONT-ABC --json --fields shortId,seer,suspectCommit,codeLocation",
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
      event: {
        kind: "parsed",
        parse: textParser((value: string) => validateHexId(value, "event ID")),
        optional: true,
        brief: "Show this event of the issue instead of the latest one",
      },
      package: {
        kind: "parsed",
        parse: parseText,
        variadic: true,
        optional: true,
        brief: "Show the version of this package on the event (repeatable)",
      },
      ...spansFlag,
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

    if (flags.event && issueArgs.length > 1) {
      throw new ValidationError(
        "--event picks an event of one issue; pass a single issue.",
        "event",
      );
    }

    const views = await fetchMultipleIssueViews({
      issueArgs,
      cwd,
      spans: flags.spans,
      eventId: flags.event,
      packages: flags.package,
    });

    yield new CommandOutput({
      issues: views,
      requestedCount: issueArgs.length,
    });
    return {
      hint: `Tip: Use '${sentry`issue explain ${primaryArg}`}' for AI root cause analysis`,
    };
  },
});
