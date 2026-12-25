/**
 * Context that JSON `--fields` can add: the issue's Seer analysis, Sentry
 * App links, and related issues (`issue view`), and an event's suspect commit,
 * code location, and agent conversations (`event view`).
 *
 * A lookup runs only when `--fields` names its field, so plain views make no
 * extra requests. Each one is best-effort and gets {@link CONTEXT_TIMEOUT_MS};
 * a failed or slow one is logged at debug level and its field is `null` or
 * `[]`. Related issues differ: `issue view --related` asks for them too, so
 * they get the full request time and a failure is reported.
 */

import type { InferOutput } from "valibot";
import type { EventViewOutputFields } from "../output-schemas/event.js";
import type { IssueViewOutputFields } from "../output-schemas/issue.js";
import {
  type EventCommitters,
  getAutofixState,
  getEventCommitters,
  getRelatedIssues,
  getStacktraceLink,
  type IssueRelationType,
  listAppIssueLinks,
  listSpans,
} from "./api-client.js";
import { extractEntry } from "./formatters/human.js";
import { ApiError, stringifyUnknown } from "./errors.js";
import { logger } from "./logger.js";
import { omitUndefined } from "./omit-undefined.js";
import { tryParseTimestamp } from "./time-range.js";
import { TRACE_ID_RE } from "./trace-id.js";
import {
  type AutofixState,
  extractRootCauses,
  extractSolution,
} from "../types/seer.js";
import type { SentryEvent, StackFrame } from "../types/index.js";

const log = logger.withTag("view-context");

type IssueViewOutput = InferOutput<typeof IssueViewOutputFields>;

/** Context that depends only on the issue. */
export type IssueContext = Pick<IssueViewOutput, "seer" | "externalIssues">;

/** Context that depends on one event. */
export type EventContext = Pick<
  InferOutput<typeof EventViewOutputFields>,
  "suspectCommit" | "codeLocation" | "agentConversations"
>;

type Seer = NonNullable<IssueContext["seer"]>;
type SuspectCommit = NonNullable<EventContext["suspectCommit"]>;
type CodeLocation = NonNullable<EventContext["codeLocation"]>;
type AgentConversation = NonNullable<
  EventContext["agentConversations"]
>[number];

/**
 * Whether `--fields` names `field` or one of its subfields, such as
 * `seer.rootCause`.
 */
export function isRequested(
  fields: readonly string[] | undefined,
  field: string,
): boolean {
  return (
    fields?.some((name) => name === field || name.startsWith(`${field}.`)) ??
    false
  );
}

/** Run `lookup` when `fields` names `field`; otherwise leave the field out. */
function ifRequested<T>(
  fields: readonly string[] | undefined,
  field: string,
  lookup: () => Promise<T>,
): Promise<T> | undefined {
  return isRequested(fields, field) ? lookup() : undefined;
}

/** Conversations listed per event; enough to find one without a trace fetch. */
const MAX_AGENT_CONVERSATIONS = 3;

/** Span search window on each side of the event. */
const CONVERSATION_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Deadline of each lookup, retries included. The transport alone allows 30s
 * per attempt (120s on `/autofix/`), which would hold up the whole view; 3s is
 * what the MCP get_issue_details tool gives the same lookups.
 */
const CONTEXT_TIMEOUT_MS = 3000;

async function bestEffort<T>(
  label: string,
  request: (signal: AbortSignal) => Promise<T>,
  fallback: T,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONTEXT_TIMEOUT_MS);
  try {
    return await request(controller.signal);
  } catch (error) {
    log.debug(
      controller.signal.aborted
        ? `Timed out fetching ${label}`
        : `Failed to fetch ${label}`,
      error,
    );
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

function toSeerSummary(state: AutofixState | null): Seer | null {
  if (!state) {
    return null;
  }
  const [rootCause] = extractRootCauses(state);
  return {
    status: state.status,
    rootCause: rootCause?.description ?? null,
    solution: extractSolution(state)?.data.one_line_summary ?? null,
    failureReason: state.failure_reason ?? null,
  };
}

/**
 * Fetch the issue's existing Seer analysis and Sentry App links that `fields`
 * names; the others are left out. Never starts a Seer run.
 *
 * @param fields - The JSON `--fields`; `undefined` fetches nothing
 */
export async function fetchIssueContext(
  orgSlug: string,
  issueId: string,
  fields: readonly string[] | undefined,
): Promise<IssueContext> {
  const [seer, externalIssues] = await Promise.all([
    ifRequested(fields, "seer", () =>
      bestEffort(
        "Seer analysis",
        async (signal) =>
          toSeerSummary(await getAutofixState(orgSlug, issueId, signal)),
        null,
      ),
    ),
    ifRequested(fields, "externalIssues", () =>
      bestEffort(
        "external issues",
        async (signal) =>
          (await listAppIssueLinks(orgSlug, issueId, signal)).map((link) => ({
            serviceType: link.serviceType,
            displayName: link.displayName,
            webUrl: link.webUrl,
          })),
        [],
      ),
    ),
  ]);
  return omitUndefined({ seer, externalIssues });
}

/** Most related issues to find for each relation type. */
const MAX_RELATED_PER_TYPE = 10;

/** Related issues, or `null` and the reason when they couldn't be loaded. */
type RelatedIssuesResult = {
  relatedIssues: IssueViewOutput["relatedIssues"];
  relatedIssuesError?: string;
};

/**
 * Find the issues related to an issue. Never rejects: a failure must not hide
 * the issue itself.
 *
 * @param types - Relation types to look for
 */
export async function fetchRelatedIssues(
  orgSlug: string,
  issueId: string,
  types: readonly IssueRelationType[],
): Promise<RelatedIssuesResult> {
  try {
    const { data, meta } = await getRelatedIssues(orgSlug, issueId, {
      types,
      limit: MAX_RELATED_PER_TYPE,
    });
    return {
      relatedIssues: {
        issues: data.map(({ issue, relations }) => ({
          id: issue.id,
          shortId: issue.shortId,
          title: issue.title,
          project: issue.project?.slug ?? null,
          status: issue.status ?? null,
          lastSeen: issue.lastSeen ?? null,
          permalink: issue.permalink ?? null,
          relations: relations.map(({ type, score }) => ({
            type,
            ...omitUndefined({ score }),
          })),
        })),
        types: meta.types.map(({ type, status, detail }) => ({
          type,
          status,
          ...omitUndefined({ detail }),
        })),
      },
    };
  } catch (error) {
    log.debug("Failed to fetch related issues", error);
    return { relatedIssues: null, relatedIssuesError: relatedFailure(error) };
  }
}

function relatedFailure(error: unknown): string {
  if (!(error instanceof ApiError)) {
    return stringifyUnknown(error);
  }
  // The issue itself was just loaded, so the endpoint is what's missing.
  return error.status === 404
    ? "This Sentry server doesn't support them."
    : (error.detail ?? error.message);
}

/** The endpoint returns the issue's suspect commit grouped by author. */
function toSuspectCommit(committers: EventCommitters): SuspectCommit | null {
  const [committer] = committers;
  const [commit] = committer?.commits ?? [];
  if (!(committer && commit)) {
    return null;
  }
  return {
    id: String(commit.id),
    message: commit.message ?? null,
    author: committer.author?.name ?? committer.author?.email ?? null,
    suspectCommitType: commit.suspectCommitType ?? null,
  };
}

/** Sentry's most relevant frame: the last in-app frame of the root exception. */
function findRelevantFrame(event: SentryEvent): StackFrame | undefined {
  const values = extractEntry(event, "exception")?.data.values ?? [];
  const root = values.findLast((value) => value.stacktrace?.frames?.length);
  return root?.stacktrace?.frames?.findLast((frame) => frame.inApp === true);
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** An SDK-embedded link is only trusted for GitHub, which needs no code mapping. */
function trustedGitHubUrl(value: unknown): URL | undefined {
  const text = nonEmpty(value);
  if (!(text && URL.canParse(text))) {
    return;
  }
  const url = new URL(text);
  const github =
    url.hostname === "github.com" || url.hostname === "www.github.com";
  return url.protocol === "https:" && github ? url : undefined;
}

async function resolveCodeLocation(
  orgSlug: string,
  project: string,
  event: SentryEvent,
  signal: AbortSignal,
): Promise<CodeLocation | null> {
  const frame = findRelevantFrame(event);
  const path = nonEmpty(frame?.filename) ?? nonEmpty(frame?.absPath);
  if (!(frame && path)) {
    return null;
  }
  const line = frame.lineNo ?? null;

  const embedded = trustedGitHubUrl(frame["sourceLink"]);
  if (embedded) {
    const [owner, repo] = embedded.pathname.split("/").filter(Boolean);
    return {
      repository: owner && repo ? `${owner}/${repo}` : null,
      path,
      line,
      url: embedded.href,
    };
  }

  const link = await getStacktraceLink(
    orgSlug,
    project,
    {
      file: path,
      platform: nonEmpty(frame.platform) ?? nonEmpty(event.platform),
      lineNo: line === null ? undefined : String(line),
      absPath: nonEmpty(frame.absPath),
      module: nonEmpty(frame.module),
      package: nonEmpty(frame.package),
      commitId: nonEmpty(event.release?.lastCommit?.id),
      groupId: nonEmpty(event.groupID),
      sdkName: nonEmpty(event.sdk?.name),
    },
    signal,
  );
  const url = nonEmpty(link.sourceUrl);
  const sourcePath = nonEmpty(link.sourcePath);
  if (!(url && sourcePath && /^https?:\/\//.test(url))) {
    return null;
  }
  return {
    repository: nonEmpty(link.config?.repoName) ?? null,
    path: sourcePath,
    line,
    url,
  };
}

/**
 * Find agent conversations in the event's trace with one bounded span search,
 * so the view never fetches the whole trace.
 */
async function findAgentConversations(
  orgSlug: string,
  event: SentryEvent,
  signal: AbortSignal,
): Promise<AgentConversation[]> {
  const traceId = event.contexts?.trace?.trace_id;
  if (!(traceId && TRACE_ID_RE.test(traceId))) {
    return [];
  }
  const timestamp = tryParseTimestamp(event.dateCreated ?? "");
  const window =
    timestamp === undefined
      ? { statsPeriod: "14d" }
      : {
          start: new Date(timestamp - CONVERSATION_WINDOW_MS).toISOString(),
          end: new Date(timestamp + CONVERSATION_WINDOW_MS).toISOString(),
        };
  const { data } = await listSpans(orgSlug, "", {
    allProjects: true,
    query: `trace:${traceId} has:gen_ai.conversation.id`,
    extraFields: ["gen_ai.conversation.id"],
    limit: MAX_AGENT_CONVERSATIONS,
    ...window,
    signal,
  });

  const conversations = new Map<string, string | null>();
  for (const span of data) {
    const conversationId = nonEmpty(span["gen_ai.conversation.id"]);
    if (conversationId && !conversations.has(conversationId)) {
      conversations.set(conversationId, span.id);
    }
  }
  return [...conversations].map(([conversationId, spanId]) => ({
    conversationId,
    spanId,
  }));
}

/**
 * Fetch the suspect commit, code location, and agent conversations of an event
 * that `fields` names; the others are left out.
 *
 * @param fields - The JSON `--fields`; `undefined` fetches nothing
 */
export async function fetchEventContext(
  orgSlug: string,
  event: SentryEvent,
  fields: readonly string[] | undefined,
): Promise<EventContext> {
  const project = nonEmpty(event.projectID);
  const [suspectCommit, codeLocation, agentConversations] = await Promise.all([
    ifRequested(fields, "suspectCommit", async () =>
      project
        ? await bestEffort(
            "suspect commits",
            async (signal) =>
              toSuspectCommit(
                await getEventCommitters(
                  orgSlug,
                  project,
                  event.eventID,
                  signal,
                ),
              ),
            null,
          )
        : null,
    ),
    ifRequested(fields, "codeLocation", async () =>
      project
        ? await bestEffort(
            "code location",
            (signal) => resolveCodeLocation(orgSlug, project, event, signal),
            null,
          )
        : null,
    ),
    ifRequested(fields, "agentConversations", () =>
      bestEffort(
        "agent conversations",
        (signal) => findAgentConversations(orgSlug, event, signal),
        [],
      ),
    ),
  ]);
  return omitUndefined({ suspectCommit, codeLocation, agentConversations });
}
