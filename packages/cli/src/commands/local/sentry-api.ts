/**
 * The Sentry API routes the Local daemon serves, so the CLI's
 * issue, event, trace, span, and log commands and `explore` read a session
 * through organization `@local` (those that declare `supportsLocal`).
 *
 * Each handler is a plain function over a {@link LocalApiSource}: request
 * parameters in, status and body out. {@link mountLocalSentryApi} puts them on
 * the daemon's or a receiver's HTTP app under `/api/0`. Bodies use the
 * `@sentry/api` types of the routes, and only the fields, sorts, and
 * parameters those commands send are served. Any other route answers {@link notServed}.
 *
 * A project is a session, by name or ID; a name reads from its newest open
 * session. Without a project, searches read the newest open session.
 */

import type {
  GetOrganizationIssueResponse,
  GetOrganizationTraceData,
  GetOrganizationTraceResponse,
  GetProjectEventResponse,
  GetProjectResponse,
  ListOrganizationEventsData,
  ListOrganizationEventsResponse,
  ListOrganizationIssueEventsResponse,
  ListOrganizationIssuesResponse,
  ListOrganizationTraceLogsData,
  ListOrganizationTraceLogsResponse,
  ResolveOrganizationEventIdResponse,
  RetrieveProjectTraceItemResponse,
} from "@sentry/api";
import {
  type MatchQuery,
  matchSearch,
  parseMatchQuery,
  findComparison,
  hasFilterOn,
  takeFilterValues,
} from "@sentry/toolkit-core/search-match";
import { statsPeriodToSeconds } from "@sentry/toolkit-core/stats-period";
import type { Hono, HonoRequest } from "hono";
import { omitUndefined } from "../../lib/omit-undefined.js";
import { tryParseTimestamp } from "../../lib/time-range.js";
import { sentry } from "../../lib/app-identity.js";
import { LOCAL_COMMANDS, LOCAL_ORG } from "../../lib/local-server.js";
import { logger } from "../../lib/logger.js";
import type { ParsedReceiverEnvelope } from "./envelope.js";
import {
  collectEventRecords,
  type LocalEventRecord,
  toProjectEvent,
} from "./event-records.js";
import {
  collectIssueEvents,
  ISSUE_EVENTS,
  issueId,
  type LocalIssue,
  seen,
  toIssue,
  toIssueEvent,
} from "./issue-records.js";
import { collectLogRecords, type LocalLogRecord } from "./log-list.js";
import type { ReceiverBuffer } from "./receiver-ingest.js";
import type { LocalSession, LocalSessionStore } from "./session-store.js";
import { buildLocalUiUrl, isLoopbackHost } from "./ui.js";
import {
  ERRORS,
  LOGS,
  numericKeys,
  type SearchDataset,
  type SearchRecord,
  SPANS,
  spanField,
} from "./search-datasets.js";
import {
  collectSpanRecords,
  type LocalAttributeValue,
  type LocalSpanRecord,
} from "./span-records.js";
import {
  findTrace,
  type LocalTraceSpan,
  type LocalTraceView,
} from "./trace-tree.js";

/** Status, body, and extra headers of a route. */
export type LocalApiResponse<T = unknown> = {
  readonly status: number;
  readonly body: T | { detail: string };
  readonly headers?: Readonly<Record<string, string>>;
};

type EventsQuery = ListOrganizationEventsData["query"];
type TraceLogsQuery = NonNullable<ListOrganizationTraceLogsData["query"]>;
type TraceLogItem = ListOrganizationTraceLogsResponse["data"][number];
type TraceQuery = NonNullable<GetOrganizationTraceData["query"]>;
type TraceItem = GetOrganizationTraceResponse[number];
type TraceSpanItem = Extract<TraceItem, { event_type: "span" }>;
type TraceErrorItem = Extract<
  TraceItem,
  { event_type: "error" | "occurrence" }
>;
type TraceItemAttribute =
  RetrieveProjectTraceItemResponse["attributes"][number];

/** What the daemon returns for a project: a session. Not in the full project shape. */
export type LocalProject = Pick<
  GetProjectResponse,
  "id" | "slug" | "name" | "platform"
>;

const DEFAULT_PER_PAGE = 50;
const MAX_PER_PAGE = 100;

function detail(status: number, message: string): LocalApiResponse<never> {
  return { status, body: { detail: message } };
}

/** A 400 in the words that tell the CLI the user's `--query` is wrong. */
function queryError(message: string): LocalApiResponse<never> {
  return detail(400, `Error parsing search query: ${message}`);
}

/** The answer for a route the daemon doesn't serve. */
export function notServed(method: string, path: string): LocalApiResponse {
  return detail(
    404,
    `Sentry Local does not serve ${method} ${path}. Commands that read '${LOCAL_ORG}': ${LOCAL_COMMANDS.join(", ")}.`,
  );
}

function wrongOrg(org: string): LocalApiResponse<never> | undefined {
  return org === LOCAL_ORG
    ? undefined
    : detail(404, `Sentry Local only serves organization '${LOCAL_ORG}'.`);
}

/** What the routes read of a session: a project of organization `@local`. */
export type LocalApiSession = Pick<
  LocalSession,
  "id" | "label" | "createdAt" | "state"
>;

/**
 * Telemetry the routes read. The daemon passes its session store
 * ({@link sessionStoreSource}); a plain receiver could pass its one buffer as
 * a single session.
 */
export type LocalApiSource = {
  /** Every session, after expired ones are dropped. */
  sessions(): readonly LocalApiSession[];
  /** A session by ID or name (a name means its newest open session). */
  find(reference: string): LocalApiSession | undefined;
  /** Decoded envelopes of a session, oldest first. */
  envelopes(sessionId: string): ParsedReceiverEnvelope[];
  /** Path of a session's stream, which the viewer reads. */
  stream(sessionId: string): string;
};

/** The daemon's session store as a {@link LocalApiSource}. */
export function sessionStoreSource(store: LocalSessionStore): LocalApiSource {
  return {
    sessions: () => {
      store.pruneExpired();
      return store.list();
    },
    find: (reference) => {
      store.pruneExpired();
      try {
        return store.choose(reference).session;
      } catch (error) {
        logger.debug(`Local session "${reference}" was not found`, error);
        return;
      }
    },
    envelopes: (sessionId) => bufferEnvelopes(store.getBuffer(sessionId)),
    stream: (sessionId) => `/stream/${encodeURIComponent(sessionId)}`,
  };
}

/** Project slug of a plain receiver's one session. */
const RECEIVER_PROJECT = "default";

/**
 * A plain receiver (`local serve`, or `local run` without `--session`) as a
 * {@link LocalApiSource}: its buffer is one open session, `default`.
 */
export function receiverSource(buffer: ReceiverBuffer): LocalApiSource {
  const session: LocalApiSession = {
    id: RECEIVER_PROJECT,
    label: RECEIVER_PROJECT,
    createdAt: Date.now(),
    state: "open",
  };
  return {
    sessions: () => [session],
    find: (reference) => (reference === RECEIVER_PROJECT ? session : undefined),
    envelopes: () => bufferEnvelopes(buffer),
    stream: () => "/stream",
  };
}

/** Decoded envelopes of a buffer, oldest first. */
function bufferEnvelopes(buffer: ReceiverBuffer): ParsedReceiverEnvelope[] {
  return buffer
    .read({ all: true })
    .flatMap((container) => {
      const parsed = container.getParsedEnvelope();
      return parsed ? [parsed] : [];
    })
    .reverse();
}

/** The newest open session, or the newest session when none is open. */
function newestSession(source: LocalApiSource): LocalApiSession | undefined {
  const sessions = [...source.sessions()].sort(
    (a, b) => b.createdAt - a.createdAt,
  );
  return sessions.find((s) => s.state === "open") ?? sessions[0];
}

/**
 * How to name a session so that the name selects it again: its label, or its
 * ID when the label now reads from another session that reuses it.
 */
function sessionReference(
  source: LocalApiSource,
  session: LocalApiSession,
): string {
  return source.find(session.label)?.id === session.id
    ? session.label
    : session.id;
}

function sessionNotFound(reference: string): LocalApiResponse<never> {
  return detail(
    404,
    `Local session '${reference}' was not found. List sessions and their IDs with: ${sentry`local session list`}`,
  );
}

// ---------------------------------------------------------------------------
// GET /projects/{org}/{project}/
// ---------------------------------------------------------------------------

/**
 * A session as a project. The ID is the session ID, which is not numeric, so
 * the CLI scopes searches with `project:<slug>` instead of `project=<id>`.
 */
export function getProject(
  source: LocalApiSource,
  params: { org: string; project: string },
): LocalApiResponse<LocalProject> {
  const refused = wrongOrg(params.org);
  if (refused) return refused;
  const session = source.find(params.project);
  if (!session) return sessionNotFound(params.project);
  return {
    status: 200,
    body: {
      id: session.id,
      slug: session.label,
      name: session.label,
      platform: null,
    },
  };
}

// ---------------------------------------------------------------------------
// Search, for GET /organizations/{org}/events/ and /trace-logs/
// ---------------------------------------------------------------------------

/** Search parameters of a route. */
type SearchParams = Pick<
  EventsQuery,
  | "query"
  | "sort"
  | "per_page"
  | "cursor"
  | "statsPeriod"
  | "start"
  | "end"
  | "project"
>;

/** Earliest and latest record time, in milliseconds, from the time params. */
function timeWindow(
  query: SearchParams,
  now: number,
): { from: number; to: number } | undefined {
  if (query.start || query.end) {
    const from = query.start ? tryParseTimestamp(query.start) : 0;
    const to = query.end ? tryParseTimestamp(query.end) : now;
    return from === undefined || to === undefined ? undefined : { from, to };
  }
  const seconds = query.statsPeriod
    ? statsPeriodToSeconds(query.statsPeriod)
    : undefined;
  if (query.statsPeriod && seconds === undefined) return;
  return { from: seconds === undefined ? 0 : now - seconds * 1000, to: now };
}

/** Sentry's `<offset>` cursor: `0:<offset>:0`. */
function cursorOffset(cursor: string | undefined): number {
  const offset = Number(cursor?.split(":")[1] ?? 0);
  return Number.isInteger(offset) && offset >= 0 ? offset : 0;
}

/** Link header with Sentry's `results` and `cursor` attributes. */
function linkHeader(
  url: string,
  offset: number,
  perPage: number,
  hasMore: boolean,
): string {
  const link = (rel: string, results: boolean, cursor: string) => {
    const target = new URL(url);
    target.searchParams.set("cursor", cursor);
    return `<${target.href}>; rel="${rel}"; results="${results}"; cursor="${cursor}"`;
  };
  return [
    link("previous", offset > 0, `0:${Math.max(0, offset - perPage)}:1`),
    link("next", hasMore, `0:${offset + perPage}:0`),
  ].join(", ");
}

type SessionSelection =
  | { sessions: readonly LocalApiSession[]; rest: MatchQuery }
  | { error: LocalApiResponse<never> };

/** The sessions named by `references`, or an error naming the first missing. */
function findSessions(
  source: LocalApiSource,
  references: readonly string[],
  rest: MatchQuery,
): SessionSelection {
  // Keyed by ID: `trace list @local/web -q project:web` names `web` twice.
  const sessions = new Map<string, LocalApiSession>();
  for (const reference of references) {
    const session = source.find(reference);
    if (!session) return { error: sessionNotFound(reference) };
    sessions.set(session.id, session);
  }
  return { sessions: [...sessions.values()], rest };
}

/**
 * Sessions a search reads: its top-level `project:` filters, or its `project`
 * IDs (`-1` for all), or every session when it filters on `project` some
 * other way (in a group, with `OR`, or negated), or the newest.
 */
function selectSessions(
  source: LocalApiSource,
  query: SearchParams,
  parsed: MatchQuery,
): SessionSelection {
  const { values, rest } = takeFilterValues(parsed, "project");
  if (values.length > 0) return findSessions(source, values, rest);
  const ids = query.project?.map(String) ?? [];
  if (ids.includes("-1")) {
    return { sessions: source.sessions(), rest };
  }
  // The CLI sends an all-digit project as `project=<id>`, not `project:`.
  if (ids.length > 0) return findSessions(source, ids, rest);
  if (hasFilterOn(rest, "project")) {
    return { sessions: source.sessions(), rest };
  }
  const newest = newestSession(source);
  return { sessions: newest ? [newest] : [], rest };
}

/** A record a search found, and its project. */
type SearchRow<R> = { readonly record: R; readonly project: string };

/** `-field` sorts descending. Ties sort by ID, so pages are stable. */
function sortRows<R extends SearchRecord>(
  rows: SearchRow<R>[],
  dataset: SearchDataset<R>,
  sort: string | undefined,
): void {
  const descending = sort?.startsWith("-") ?? true;
  const key = sort ? sort.replace(/^-/, "") : "timestamp";
  rows.sort((a, b) => {
    const left = dataset.field(a.record, a.project, key);
    const right = dataset.field(b.record, b.project, key);
    const order =
      (typeof left === "number" && typeof right === "number"
        ? left - right
        : String(left ?? "").localeCompare(String(right ?? ""))) ||
      dataset.id(a.record).localeCompare(dataset.id(b.record));
    return descending ? -order : order;
  });
}

/** An aggregate such as `count()`, which the daemon doesn't compute. */
const AGGREGATE_RE = /\(.*\)$/;

/** Parameters of {@link search}. */
type SearchRequest = {
  url: string;
  query: SearchParams;
  now?: number | undefined;
  /**
   * Read these traces, in every session unless the query names some, instead
   * of the newest session.
   */
  traceIds?: readonly string[];
};

/** Every record of a dataset that matches `query` and the time range. */
function findRows<R extends SearchRecord>(
  source: LocalApiSource,
  dataset: SearchDataset<R>,
  params: SearchRequest,
): { rows: SearchRow<R>[] } | { error: LocalApiResponse<never> } {
  const { query, traceIds } = params;
  const now = params.now ?? Date.now();
  const window = timeWindow(query, now);
  if (!window) return { error: detail(400, "Invalid time range.") };

  let parsed: MatchQuery;
  try {
    parsed = parseMatchQuery(query.query ?? "", dataset.searchTypes);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { error: queryError(message) };
  }
  for (const [key, example] of Object.entries(dataset.listFilters ?? {})) {
    const comparison = findComparison(parsed, key);
    if (comparison) {
      return {
        error: queryError(
          `Sentry Local can't compare '${key}', as in '${comparison}'. List the values instead, such as ${example}.`,
        ),
      };
    }
  }
  const selection = selectSessions(
    source,
    { ...query, ...(traceIds && { project: [-1] }) },
    parsed,
  );
  if ("error" in selection) return selection;

  const candidates = selection.sessions.flatMap((session) => {
    const project = sessionReference(source, session);
    // A `project:` filter names a session by its name or its ID.
    const names = [project, session.id];
    return dataset
      .collect(source.envelopes(session.id), session.id)
      .filter(({ traceId }) => !traceIds || traceIds.includes(traceId ?? ""))
      .map((record) => ({ record, project, names }));
  });
  // Parse again with the numeric attributes the records have, so comparisons
  // on them read as numbers.
  const rest = parseMatchQuery(
    selection.rest.map((token) => token.text).join(""),
    {
      ...dataset.searchTypes,
      numeric: [
        ...(dataset.searchTypes.numeric ?? []),
        ...numericKeys(candidates.map(({ record }) => record)),
      ],
    },
  );
  const rows = candidates.filter(({ record, project, names }) => {
    const time = dataset.time(record);
    return (
      time >= window.from &&
      time <= window.to &&
      matchSearch(
        rest,
        (key) =>
          key === "project" ? names : dataset.field(record, project, key),
        { now },
      )
    );
  });
  return { rows };
}

/** The page of `items` that `per_page` and `cursor` select, and its Link header. */
function pageOf<T>(
  items: readonly T[],
  { url, query }: Pick<SearchRequest, "url" | "query">,
): { page: T[]; headers: { Link: string } } {
  const perPage = Math.min(query.per_page ?? DEFAULT_PER_PAGE, MAX_PER_PAGE);
  const offset = cursorOffset(query.cursor);
  const hasMore = offset + perPage < items.length;
  return {
    page: items.slice(offset, offset + perPage),
    headers: { Link: linkHeader(url, offset, perPage, hasMore) },
  };
}

/**
 * Search the records of a dataset: `query`, `sort` on one field, `per_page`,
 * `cursor`, and `statsPeriod` or `start`/`end`.
 *
 * @returns The page and its Link header, or the error to answer
 */
function search<R extends SearchRecord>(
  source: LocalApiSource,
  dataset: SearchDataset<R>,
  params: SearchRequest,
):
  | { page: SearchRow<R>[]; headers: { Link: string } }
  | { error: LocalApiResponse<never> } {
  const found = findRows(source, dataset, params);
  if ("error" in found) return found;
  sortRows(found.rows, dataset, params.query.sort);
  return pageOf(found.rows, params);
}

/** Rows of an event search, with the requested fields. */
function eventRows<R extends SearchRecord>(
  source: LocalApiSource,
  dataset: SearchDataset<R>,
  params: { url: string; query: EventsQuery; now?: number },
): LocalApiResponse<ListOrganizationEventsResponse> {
  const fields = params.query.field;
  const aggregate = [...fields, params.query.sort ?? ""].find((field) =>
    AGGREGATE_RE.test(field),
  );
  if (aggregate) {
    return detail(
      400,
      `Sentry Local does not compute aggregates such as '${aggregate}'. Ask for plain fields, such as ${dataset.exampleFields.join(", ")}.`,
    );
  }
  const found = search(source, dataset, params);
  if ("error" in found) return found.error;
  return {
    status: 200,
    headers: found.headers,
    body: {
      data: found.page.map(({ record, project }) =>
        Object.fromEntries(
          fields.map((field) => [field, dataset.row(record, project, field)]),
        ),
      ),
      meta: {
        fields: Object.fromEntries(
          fields.map((field) => [field, dataset.fieldTypes[field] ?? "string"]),
        ),
        units: { "span.duration": "millisecond" },
        dataset: params.query.dataset,
      },
    },
  };
}

/**
 * Event search over spans, as `trace list` (`is_transaction:true`) and
 * `span list` send it, logs, as `log list`, `log tail`, and `log view` do, or
 * errors, as `explore` does. Other datasets are not served.
 */
export function listEvents(
  source: LocalApiSource,
  params: { org: string; url: string; query: EventsQuery; now?: number },
): LocalApiResponse<ListOrganizationEventsResponse> {
  const refused = wrongOrg(params.org);
  if (refused) return refused;
  switch (params.query.dataset) {
    case "spans":
      return eventRows(source, SPANS, params);
    case "logs":
      return eventRows(source, LOGS, params);
    case "errors":
      return eventRows(source, ERRORS, params);
    default:
      return detail(
        400,
        `Sentry Local only searches datasets 'errors', 'spans', and 'logs', not '${params.query.dataset}'.`,
      );
  }
}

/** Logs of a trace, from every session unless the query names one. */
export function listTraceLogs(
  source: LocalApiSource,
  params: { org: string; url: string; query: TraceLogsQuery; now?: number },
): LocalApiResponse<ListOrganizationTraceLogsResponse> {
  const refused = wrongOrg(params.org);
  if (refused) return refused;
  const { traceId = [], sort, replayId: _, ...query } = params.query;
  const found = search(source, LOGS, {
    ...params,
    query: { ...query, ...(sort?.[0] && { sort: sort[0] }) },
    traceIds: traceId.map((id) => id.toLowerCase()),
  });
  if ("error" in found) return found.error;
  const data = found.page.map(({ record, project }): TraceLogItem => ({
    id: record.id,
    "project.id": 0,
    trace: record.traceId ?? "",
    severity_number: record.severityNumber ?? 0,
    severity: record.level ?? "info",
    timestamp: String(LOGS.row(record, project, "timestamp")),
    timestamp_precise: Number(LOGS.row(record, project, "timestamp_precise")),
    message: record.body,
  }));
  return {
    status: 200,
    headers: found.headers,
    body: {
      data,
      meta: { fields: { ...LOGS.fieldTypes } },
      confidence: data.map(() => ({})),
    },
  };
}

// ---------------------------------------------------------------------------
// GET /organizations/{org}/trace/{traceId}/
// ---------------------------------------------------------------------------

/** The session holding a trace and its spans, newest activity first. */
function findTraceSession(
  source: LocalApiSource,
  traceId: string,
):
  | {
      session: LocalApiSession;
      view: LocalTraceView;
      spans: LocalSpanRecord[];
    }
  | undefined {
  for (const session of source.sessions()) {
    const envelopes = source.envelopes(session.id);
    const found = findTrace(envelopes, traceId);
    if (found && "view" in found && found.view.traceId === traceId) {
      return {
        session,
        view: found.view,
        spans: collectSpanRecords(envelopes).filter(
          (span) => span.traceId === traceId,
        ),
      };
    }
  }
  return;
}

/** Context every span and error of a trace response shares. */
type TraceContext = {
  session: LocalApiSession;
  /** Project slug of the items; see {@link sessionReference}. */
  project: string;
  records: ReadonlyMap<string, LocalSpanRecord>;
  attributes: readonly string[];
};

function toErrorItem(
  error: {
    title: string;
    eventId?: string | undefined;
    level?: string | undefined;
    timestamp?: number | undefined;
  },
  context: TraceContext,
  transaction: string,
): TraceErrorItem {
  return {
    event_type: "error",
    description: error.title,
    event_id: error.eventId ?? "",
    project_id: 0,
    project_slug: context.project,
    transaction,
    issue_id: 0,
    level: error.level ?? "error",
    start_timestamp: error.timestamp ?? 0,
    culprit: null,
    short_id: null,
    issue_type: 1,
  };
}

function toSpanItem(
  span: LocalTraceSpan,
  context: TraceContext,
): TraceSpanItem {
  const record = context.records.get(span.span_id);
  const transaction = record?.transaction ?? span.transaction ?? "";
  const end = span.end_timestamp ?? span.start_timestamp;
  const additional = Object.fromEntries(
    context.attributes.flatMap((name) => {
      const value = record
        ? spanField(record, context.project, name)
        : undefined;
      return value === undefined || value === null ? [] : [[name, value]];
    }),
  );
  return {
    event_type: "span",
    event_id: span.span_id,
    description: span.description ?? "",
    project_id: 0,
    project_slug: context.project,
    transaction,
    children: span.children.map(
      (child) =>
        toSpanItem(child, context) as TraceSpanItem["children"][number],
    ),
    errors: (span.errors ?? []).map((error) =>
      toErrorItem(error, context, transaction),
    ),
    occurrences: [],
    duration: (end - span.start_timestamp) * 1000,
    start_timestamp: span.start_timestamp,
    end_timestamp: end,
    measurements: {},
    browser_web_vital: {},
    mobile_app_vital: {},
    op: span.op ?? "",
    name: span.op ?? "",
    parent_span_id: span.parent_span_id ?? null,
    profile_id: "",
    profiler_id: "",
    sdk_name: record?.sdkName ?? "",
    is_transaction: record?.isTransaction ?? span.is_transaction === true,
    transaction_id: span.event_id ?? "",
    ...(context.attributes.length > 0 && {
      additional_attributes: additional,
    }),
  };
}

/**
 * A trace's span tree, joined across every process in the session that holds
 * it, and its errors that have no span. Logs are not part of this route.
 * Time parameters are ignored: a session is small.
 */
export function getTrace(
  source: LocalApiSource,
  params: { org: string; traceId: string; query: TraceQuery },
): LocalApiResponse<GetOrganizationTraceResponse> {
  const refused = wrongOrg(params.org);
  if (refused) return refused;
  const found = findTraceSession(source, params.traceId.toLowerCase());
  if (!found) return { status: 200, body: [] };
  const raw = params.query.additional_attributes;
  const context: TraceContext = {
    session: found.session,
    project: sessionReference(source, found.session),
    records: new Map(found.spans.map((span) => [span.spanId, span])),
    attributes: raw === undefined ? [] : [raw].flat(),
  };
  const { view } = found;
  return {
    status: 200,
    body: [
      ...view.spans.map((span) => toSpanItem(span, context)),
      ...view.errors.map((error) => toErrorItem(error, context, "")),
    ],
  };
}

// ---------------------------------------------------------------------------
// GET /projects/{org}/{project}/trace-items/{itemId}/
// ---------------------------------------------------------------------------

function typedAttribute(
  name: string,
  value: LocalAttributeValue,
): TraceItemAttribute {
  if (typeof value === "boolean") return { name, type: "bool", value };
  if (typeof value === "number") {
    return { name, type: Number.isInteger(value) ? "int" : "float", value };
  }
  return { name, type: "str", value };
}

/** What {@link getTraceItem} answers with. */
type TraceItemRecord = {
  readonly id: string;
  /** Seconds since the epoch. */
  readonly time: number;
  readonly attributes: readonly [string, LocalAttributeValue | undefined][];
};

function spanItem(span: LocalSpanRecord): TraceItemRecord {
  return {
    id: span.spanId,
    time: span.start,
    attributes: [
      ["span.op", span.op],
      ["span.description", span.description],
      ["span.status", span.status],
      ["transaction", span.transaction],
      ["is_transaction", span.isTransaction],
      ["parent_span", span.parentSpanId],
      ...Object.entries(span.attributes),
    ],
  };
}

function logItem(log: LocalLogRecord): TraceItemRecord {
  return {
    id: log.id,
    time: log.time,
    attributes: [
      ["message", log.body],
      ["severity", log.level],
      ["span_id", log.spanId],
      ...Object.entries(log.attributes),
    ],
  };
}

/** The items of a type in a trace. Undefined for a type that is not served. */
function traceItems(
  envelopes: readonly ParsedReceiverEnvelope[],
  itemType: string,
  traceId: string,
): TraceItemRecord[] | undefined {
  const inTrace = (record: { traceId?: string | undefined }) =>
    record.traceId === traceId;
  switch (itemType) {
    case "spans":
      return collectSpanRecords(envelopes).filter(inTrace).map(spanItem);
    case "logs":
      return collectLogRecords(envelopes).filter(inTrace).map(logItem);
    default:
      return;
  }
}

/**
 * Every attribute of one span or log. It is looked up by trace and item ID
 * in every session, since the project of a span in `trace view` is a session
 * name that newer sessions may reuse.
 */
export function getTraceItem(
  source: LocalApiSource,
  params: {
    org: string;
    itemId: string;
    traceId: string;
    itemType: string;
  },
): LocalApiResponse<RetrieveProjectTraceItemResponse> {
  const refused = wrongOrg(params.org);
  if (refused) return refused;
  const traceId = params.traceId.toLowerCase();
  for (const session of source.sessions()) {
    const items = traceItems(
      source.envelopes(session.id),
      params.itemType,
      traceId,
    );
    if (!items) {
      return detail(
        400,
        `Sentry Local only serves item_type 'spans' and 'logs', not '${params.itemType}'.`,
      );
    }
    const item = items.find(({ id }) => id === params.itemId);
    if (!item) continue;
    return {
      status: 200,
      body: {
        itemId: item.id,
        timestamp: new Date(item.time * 1000).toISOString(),
        attributes: item.attributes.flatMap(([name, value]) =>
          value === undefined ? [] : [typedAttribute(name, value)],
        ),
        meta: {},
        links: null,
      },
    };
  }
  return detail(404, `'${params.itemId}' was not found in Sentry Local.`);
}

// ---------------------------------------------------------------------------
// GET /projects/{org}/{project}/events/{eventId}/
// GET /organizations/{org}/eventids/{eventId}/
// ---------------------------------------------------------------------------

/** An event in a session, by its full ID in lower case. */
function findEvent(
  source: LocalApiSource,
  session: LocalApiSession,
  eventId: string,
): LocalEventRecord | undefined {
  return collectEventRecords(source.envelopes(session.id)).find(
    ({ id }) => id === eventId.toLowerCase(),
  );
}

/** ID of an event's issue. Transactions have none. */
function groupId(
  session: LocalApiSession,
  event: LocalEventRecord,
): string | undefined {
  return event.type === "transaction" ? undefined : issueId(session.id, event);
}

/** One error, message, or transaction of a session. */
export function getProjectEvent(
  source: LocalApiSource,
  params: { org: string; project: string; eventId: string },
): LocalApiResponse<GetProjectEventResponse> {
  const refused = wrongOrg(params.org);
  if (refused) return refused;
  const session = source.find(params.project);
  if (!session) return sessionNotFound(params.project);
  const event = findEvent(source, session, params.eventId);
  return event
    ? { status: 200, body: toProjectEvent(event, groupId(session, event)) }
    : detail(
        404,
        `Event '${params.eventId}' was not found in Local session '${params.project}'.`,
      );
}

/** The session that holds an event, and the event. */
export function resolveEventId(
  source: LocalApiSource,
  params: { org: string; eventId: string },
): LocalApiResponse<ResolveOrganizationEventIdResponse> {
  const refused = wrongOrg(params.org);
  if (refused) return refused;
  for (const session of source.sessions()) {
    const event = findEvent(source, session, params.eventId);
    if (!event) continue;
    return {
      status: 200,
      body: {
        organizationSlug: LOCAL_ORG,
        projectSlug: sessionReference(source, session),
        groupId: groupId(session, event) ?? "",
        eventId: event.id,
        event: toProjectEvent(event, groupId(session, event)),
      },
    };
  }
  return detail(
    404,
    `Event '${params.eventId}' was not found in Sentry Local.`,
  );
}

// ---------------------------------------------------------------------------
// GET /organizations/{org}/issues/, /issues/{id}/, /issues/{id}/events/, and
// /issues/{id}/events/latest/
// ---------------------------------------------------------------------------

/** An `is:` filter, also negated or in a group. */
const IS_FILTER_RE = /(?<=^|[\s(!])is:([^\s()]*)/gi;

/**
 * An issue query with `is:unresolved`, which the CLI's `@latest` sends and
 * every local issue matches, as a filter that `parseMatchQuery` takes.
 */
function readIsFilters(
  query = "",
): { query: string } | { error: LocalApiResponse<never> } {
  const other = [...query.matchAll(IS_FILTER_RE)].find(
    ([, value]) => value?.toLowerCase() !== "unresolved",
  );
  return other
    ? {
        error: queryError(
          `'${other[0]}' is not available: every issue in Sentry Local is unresolved.`,
        ),
      }
    : { query: query.replace(IS_FILTER_RE, "status:unresolved") };
}

/** An issue a search found, its project, and the events of it that matched. */
type FoundIssue = SearchRow<LocalIssue> & {
  readonly events: LocalEventRecord[];
};

/** What each `sort` orders issues by, highest first. */
const ISSUE_SORTS: Readonly<Record<string, (found: FoundIssue) => number>> = {
  date: ({ record }) => seen(record).last,
  // The CLI's default. Local has no relevance score to rank by.
  recommended: ({ record }) => seen(record).last,
  new: ({ record }) => seen(record).first,
  freq: ({ events }) => events.length,
};

/**
 * Issues with an event that matches the query and the time range, and the
 * number of events that do.
 */
export function listIssues(
  source: LocalApiSource,
  params: { org: string; url: string; query: SearchParams; now?: number },
): LocalApiResponse<ListOrganizationIssuesResponse> {
  const refused = wrongOrg(params.org);
  if (refused) return refused;
  const { sort = "date" } = params.query;
  const rank = ISSUE_SORTS[sort];
  if (!rank) {
    return detail(
      400,
      `Sort key '${sort}' not supported. Sentry Local sorts issues by date, new, or freq.`,
    );
  }
  const read = readIsFilters(params.query.query);
  if ("error" in read) return read.error;
  const query = { ...params.query, ...read };
  const found = findRows(source, ISSUE_EVENTS, { ...params, query });
  if ("error" in found) return found.error;

  const byId = new Map<string, FoundIssue>();
  for (const { record: event, project } of found.rows) {
    const { issue } = event;
    const match = byId.get(issue.id) ?? { record: issue, project, events: [] };
    byId.set(issue.id, match);
    match.events.push(event);
  }
  const issues = [...byId.values()].sort(
    (a, b) => rank(b) - rank(a) || a.record.id.localeCompare(b.record.id),
  );
  const { page, headers } = pageOf(issues, { url: params.url, query });
  return {
    status: 200,
    headers,
    body: page.map(({ record, project, events }) =>
      toIssue(record, project, {
        counted: events,
        requestUrl: params.url,
      }),
    ),
  };
}

/** An issue by ID, from any session, or the error to answer. */
function findIssue(
  source: LocalApiSource,
  params: { org: string; issueId: string },
):
  | { issue: LocalIssue; session: LocalApiSession }
  | { error: LocalApiResponse<never> } {
  const refused = wrongOrg(params.org);
  if (refused) return { error: refused };
  for (const session of source.sessions()) {
    const event = collectIssueEvents(
      source.envelopes(session.id),
      session.id,
    ).find(({ issue }) => issue.id === params.issueId);
    if (event) return { issue: event.issue, session };
  }
  return {
    error: detail(
      404,
      `Issue '${params.issueId}' was not found in Sentry Local.`,
    ),
  };
}

/** One issue, with every event the session holds of it. */
export function getIssue(
  source: LocalApiSource,
  params: { org: string; issueId: string; url: string },
): LocalApiResponse<GetOrganizationIssueResponse> {
  const found = findIssue(source, params);
  if ("error" in found) return found.error;
  const { issue, session } = found;
  return {
    status: 200,
    body: {
      ...toIssue(issue, sessionReference(source, session), {
        requestUrl: params.url,
      }),
      activity: [],
      seenBy: [],
      participants: [],
      userReportCount: 0,
    } as unknown as GetOrganizationIssueResponse,
  };
}

/** The events of an issue, newest first. */
export function listIssueEvents(
  source: LocalApiSource,
  params: {
    org: string;
    issueId: string;
    url: string;
    query: SearchParams & { full?: boolean };
    now?: number;
  },
): LocalApiResponse<ListOrganizationIssueEventsResponse> {
  const found = findIssue(source, params);
  if ("error" in found) return found.error;
  const { issue, session } = found;
  const events = search(
    {
      ...source,
      sessions: () => [session],
      find: (reference) =>
        source.find(reference)?.id === session.id ? session : undefined,
    },
    { ...ERRORS, collect: () => [...issue.events] },
    params,
  );
  if ("error" in events) return events.error;
  return {
    status: 200,
    headers: events.headers,
    body: events.page.map(({ record }) =>
      toIssueEvent(record, issue.id, params.query.full ?? false),
    ),
  };
}

/** The newest event of an issue. */
export function getLatestIssueEvent(
  source: LocalApiSource,
  params: { org: string; issueId: string },
): LocalApiResponse<GetProjectEventResponse> {
  const found = findIssue(source, params);
  if ("error" in found) return found.error;
  const { issue } = found;
  return {
    status: 200,
    body: toProjectEvent(issue.events.at(-1) as LocalEventRecord, issue.id),
  };
}

// ---------------------------------------------------------------------------
// Web pages: /organizations/{org}/...
// ---------------------------------------------------------------------------

/** Whether a session holds what a link names. */
type Holds = (
  source: LocalApiSource,
  session: LocalApiSession,
  id: string,
) => boolean;

/** Where a link to one trace, issue, event, or log has its ID. */
const PAGES: readonly { id: RegExp; holds: Holds }[] = [
  {
    id: /\/traces\/trace\/([\da-f]+)\/\?/,
    holds: (source, session, id) => {
      const found = findTrace(source.envelopes(session.id), id);
      return (
        found !== undefined && "view" in found && found.view.traceId === id
      );
    },
  },
  {
    id: /\/issues\/(\d+)\/\?/,
    holds: (source, session, id) =>
      collectIssueEvents(source.envelopes(session.id), session.id).some(
        ({ issue }) => issue.id === id,
      ),
  },
  {
    id: /\?query=event\.id:([\da-f]+)$/,
    holds: (source, session, id) =>
      findEvent(source, session, id) !== undefined,
  },
  {
    id: /\?query=sentry\.item_id:([\da-f-]+)$/,
    holds: (source, session, id) =>
      LOGS.collect(source.envelopes(session.id), session.id).some(
        (log) => log.id === id,
      ),
  },
];

/**
 * Sentry's page for a trace, issue, event, or log: the viewer, on the session
 * that holds it. The viewer has no page for just one of them.
 */
function webPage(
  source: LocalApiSource,
  { org, url }: { org: string; url: string },
): { location: string } | { error: LocalApiResponse<never> } {
  const refused = wrongOrg(org);
  if (refused) return { error: refused };
  const { hostname, pathname, searchParams: query } = new URL(url);
  const link = `${pathname}?query=${query.get("query") ?? ""}`.toLowerCase();
  for (const page of PAGES) {
    const id = page.id.exec(link)?.[1];
    if (id === undefined) continue;
    const session = source.sessions().find((s) => page.holds(source, s, id));
    if (!session) {
      return { error: detail(404, `'${id}' was not found in Sentry Local.`) };
    }
    // The viewer connects only to a loopback address.
    if (isLoopbackHost(hostname)) {
      const stream = new URL(source.stream(session.id), url);
      return { location: buildLocalUiUrl(stream.href) };
    }
  }
  return { error: detail(404, `Sentry Local has no page at ${pathname}.`) };
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

/** Base path of the Sentry API, as the `@sentry/api` SDK requests it. */
const API_PREFIX = "/api/0";

function respond(response: LocalApiResponse): Response {
  return Response.json(response.body, {
    status: response.status,
    ...(response.headers && { headers: response.headers }),
  });
}

/** The search parameters both search routes take. */
function searchParams(req: HonoRequest) {
  const perPage = req.query("per_page");
  return omitUndefined({
    query: req.query("query"),
    per_page: perPage === undefined ? undefined : Number(perPage),
    cursor: req.query("cursor"),
    statsPeriod: req.query("statsPeriod"),
    start: req.query("start"),
    end: req.query("end"),
    project: req.queries("project"),
  });
}

/**
 * Mount the routes on the daemon's or a receiver's app, after its own origin
 * checks. The routes add no CORS headers: browser pages can't read the
 * daemon's, a receiver's follow its loopback and `--allowed-origin` rules,
 * and the hosted viewer can read neither.
 */
export function mountLocalSentryApi(app: Hono, source: LocalApiSource): void {
  app.get(`${API_PREFIX}/projects/:org/:project/`, (c) =>
    respond(
      getProject(source, {
        org: c.req.param("org"),
        project: c.req.param("project"),
      }),
    ),
  );
  app.get(`${API_PREFIX}/organizations/:org/events/`, (c) =>
    respond(
      listEvents(source, {
        org: c.req.param("org"),
        url: c.req.url,
        query: {
          ...searchParams(c.req),
          dataset: c.req.query("dataset") as EventsQuery["dataset"],
          field: c.req.queries("field") ?? [],
          ...omitUndefined({ sort: c.req.query("sort") }),
        },
      }),
    ),
  );
  app.get(`${API_PREFIX}/organizations/:org/trace-logs/`, (c) =>
    respond(
      listTraceLogs(source, {
        org: c.req.param("org"),
        url: c.req.url,
        query: {
          ...searchParams(c.req),
          ...omitUndefined({
            traceId: c.req.queries("traceId"),
            sort: c.req.queries("sort"),
          }),
        },
      }),
    ),
  );
  app.get(`${API_PREFIX}/organizations/:org/trace/:traceId/`, (c) =>
    respond(
      getTrace(source, {
        org: c.req.param("org"),
        traceId: c.req.param("traceId"),
        query: omitUndefined({
          additional_attributes: c.req.queries("additional_attributes"),
        }),
      }),
    ),
  );
  app.get(`${API_PREFIX}/projects/:org/:project/trace-items/:itemId/`, (c) =>
    respond(
      getTraceItem(source, {
        org: c.req.param("org"),
        itemId: c.req.param("itemId"),
        traceId: c.req.query("trace_id") ?? "",
        itemType: c.req.query("item_type") ?? "",
      }),
    ),
  );
  app.get(`${API_PREFIX}/projects/:org/:project/events/:eventId/`, (c) =>
    respond(
      getProjectEvent(source, {
        org: c.req.param("org"),
        project: c.req.param("project"),
        eventId: c.req.param("eventId"),
      }),
    ),
  );
  app.get(`${API_PREFIX}/organizations/:org/eventids/:eventId/`, (c) =>
    respond(
      resolveEventId(source, {
        org: c.req.param("org"),
        eventId: c.req.param("eventId"),
      }),
    ),
  );
  const issues = `${API_PREFIX}/organizations/:org/issues`;
  app.get(`${issues}/`, (c) =>
    respond(
      listIssues(source, {
        org: c.req.param("org"),
        url: c.req.url,
        query: {
          ...searchParams(c.req),
          per_page: Number(c.req.query("limit") ?? DEFAULT_PER_PAGE),
          ...omitUndefined({ sort: c.req.query("sort") }),
        },
      }),
    ),
  );
  app.get(`${issues}/:issueId/`, (c) =>
    respond(getIssue(source, { ...c.req.param(), url: c.req.url })),
  );
  app.get(`${issues}/:issueId/events/`, (c) =>
    respond(
      listIssueEvents(source, {
        ...c.req.param(),
        url: c.req.url,
        query: {
          ...searchParams(c.req),
          full: c.req.query("full") === "true",
        },
      }),
    ),
  );
  app.get(`${issues}/:issueId/events/latest/`, (c) =>
    respond(getLatestIssueEvent(source, c.req.param())),
  );
  // Sentry's web pages, which the CLI links to on every server.
  app.get("/organizations/:org/*", (c) => {
    const page = webPage(source, { org: c.req.param("org"), url: c.req.url });
    return "location" in page ? c.redirect(page.location) : respond(page.error);
  });
  // GET only: a receiver ingests envelopes at POST /api/<project>/envelope/.
  app.get(`${API_PREFIX}/*`, (c) =>
    respond(notServed(c.req.method, new URL(c.req.url).pathname)),
  );
}
