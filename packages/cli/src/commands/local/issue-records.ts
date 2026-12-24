/**
 * Issues of a Local session, for the Sentry API routes the daemon serves
 * (`sentry-api.ts`): its error and message events, grouped by
 * {@link groupingKey}. Nothing is stored: each request groups the events the
 * session still holds.
 */

import { createHash } from "node:crypto";
import type {
  ListOrganizationIssueEventsResponse,
  ListOrganizationIssuesResponse,
} from "@sentry/api";
import { LOCAL_ORG } from "../../lib/local-server.js";
import { omitUndefined } from "../../lib/omit-undefined.js";
import type { ParsedReceiverEnvelope } from "./envelope.js";
import { groupingKey } from "./event-grouping.js";
import { type LocalEventRecord, toProjectEvent } from "./event-records.js";
import { record, text } from "./payload-values.js";
import { exceptionValues } from "./exception-values.js";
import { ERRORS, type SearchDataset } from "./search-datasets.js";

/** Events of one session that {@link groupingKey} puts together. */
export type LocalIssue = {
  readonly id: string;
  /** Every one the session holds, oldest first. Never empty. */
  readonly events: readonly LocalEventRecord[];
};

/** An error or message event, and its issue. */
type LocalIssueEvent = LocalEventRecord & { readonly issue: LocalIssue };

type IssueItem = ListOrganizationIssuesResponse[number];

/**
 * ID of an event's issue. The same key in the same session always has the
 * same ID, so it outlives the events. It is 12 digits, since Sentry's IDs are
 * numeric and the CLI reads `<org>/<digits>` as one.
 */
export function issueId(sessionId: string, event: LocalEventRecord): string {
  const hash = createHash("sha256")
    .update(`${sessionId}\n${groupingKey(event.payload)}`)
    .digest()
    .readUIntBE(0, 6);
  return String(1e11 + (hash % 9e11));
}

/** The error and message events in a session's envelopes, with their issues. */
export function collectIssueEvents(
  envelopes: readonly ParsedReceiverEnvelope[],
  sessionId: string,
): LocalIssueEvent[] {
  const issues = new Map<string, { id: string; events: LocalEventRecord[] }>();
  return ERRORS.collect(envelopes, sessionId)
    .sort((a, b) => a.time - b.time)
    .map((event) => {
      const id = issueId(sessionId, event);
      const issue = issues.get(id) ?? { id, events: [] };
      issues.set(id, issue);
      issue.events.push(event);
      return { ...event, issue };
    });
}

/** When an issue's first and last events happened, in seconds. */
export function seen({ events }: LocalIssue): { first: number; last: number } {
  return { first: events[0]?.time ?? 0, last: events.at(-1)?.time ?? 0 };
}

/** Issue search: {@link ERRORS}, and the fields of an event's issue. */
export const ISSUE_EVENTS: SearchDataset<LocalIssueEvent> = {
  ...ERRORS,
  collect: collectIssueEvents,
  field: (event, project, key) => {
    switch (key) {
      case "issue":
        return shortId(event.issue);
      case "issue.id":
        return event.issue.id;
      case "status":
        return "unresolved";
      case "firstSeen":
      case "age":
        return seen(event.issue).first * 1000;
      case "lastSeen":
        return seen(event.issue).last * 1000;
      case "timesSeen":
        return event.issue.events.length;
      default:
        return ERRORS.field(event, project, key);
    }
  },
  searchTypes: {
    date: ["timestamp", "firstSeen", "age", "lastSeen"],
    numeric: ["timesSeen"],
  },
};

/**
 * What Local shows as a short ID: the target that selects the issue in a
 * command, which no short ID in Sentry looks like.
 */
function shortId(issue: LocalIssue): string {
  return `${LOCAL_ORG}/${issue.id}`;
}

/** Distinct users in events, or undefined when no event names one. */
function countUsers(events: readonly LocalEventRecord[]): number | undefined {
  const users = events.flatMap(({ payload }) => {
    const user = record(payload["user"]);
    const id = user["id"] ?? user["email"] ?? user["username"];
    return typeof id === "string" || typeof id === "number" ? [`${id}`] : [];
  });
  return users.length > 0 ? new Set(users).size : undefined;
}

/** Whether an event has an exception that the app did not handle. */
export function isUnhandled(payload: Record<string, unknown>): boolean {
  return exceptionValues(payload["exception"]).some(
    (value) => record(record(value)["mechanism"])["handled"] === false,
  );
}

const LEVELS = ["debug", "info", "warning", "error", "fatal"] as const;

function issueLevel(level: string): NonNullable<IssueItem["level"]> {
  return LEVELS.find((known) => known === level) ?? "unknown";
}

type IssueOptions = {
  /** The events to count: every one, or those a search matched. */
  counted?: readonly LocalEventRecord[];
  /** URL of the API request, whose server also has the issue's page. */
  requestUrl: string;
};

/**
 * An issue as Sentry returns it, described by its latest event. What a
 * session can't know, such as an assignee or a priority, is empty or left out.
 */
export function toIssue(
  issue: LocalIssue,
  project: string,
  { counted = issue.events, requestUrl }: IssueOptions,
): IssueItem {
  const latest = issue.events.at(-1) as LocalEventRecord;
  const { first, last } = seen(issue);
  return {
    id: issue.id,
    shareId: null,
    shortId: shortId(issue),
    title: latest.title,
    culprit: latest.transaction ?? null,
    assignedTo: null,
    permalink: new URL(
      `/organizations/${LOCAL_ORG}/issues/${issue.id}/`,
      requestUrl,
    ).href,
    logger: text(latest.payload["logger"]) ?? null,
    level: issueLevel(latest.level),
    status: "unresolved",
    statusDetails: {},
    substatus: null,
    isPublic: false,
    platform: latest.platform ?? null,
    priority: null,
    priorityLockedAt: null,
    seerFixabilityScore: null,
    seerAutofixLastTriggered: null,
    seerExplorerAutofixLastTriggered: null,
    // A session ID is not numeric, as a project ID must be.
    project: { id: "0", name: project, slug: project, platform: null },
    type: latest.type,
    issueType: "error",
    issueCategory: "error",
    metadata: toProjectEvent(latest).metadata,
    numComments: 0,
    isBookmarked: false,
    isSubscribed: false,
    subscriptionDetails: null,
    hasSeen: false,
    annotations: [],
    isUnhandled: issue.events.some(({ payload }) => isUnhandled(payload)),
    count: String(counted.length),
    ...omitUndefined({ userCount: countUsers(counted) }),
    firstSeen: new Date(first * 1000).toISOString(),
    lastSeen: new Date(last * 1000).toISOString(),
  };
}

/** An event of an issue, as a list has it: without its body unless `full`. */
export function toIssueEvent(
  event: LocalEventRecord,
  groupId: string,
  full: boolean,
): ListOrganizationIssueEventsResponse[number] {
  const { entries, contexts, context, ...item } = toProjectEvent(
    event,
    groupId,
  );
  return {
    ...item,
    ...(full && { entries, contexts, context }),
    "event.type": event.type,
    crashFile: null,
  } as unknown as ListOrganizationIssueEventsResponse[number];
}
