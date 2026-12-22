/**
 * The Sentry API routes the Local daemon serves, so `sentry trace list` and
 * `sentry trace view` read a session through organization `@local`
 * (`lib/local-server.ts`).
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
  GetOrganizationTraceData,
  GetOrganizationTraceResponse,
  GetProjectResponse,
  ListOrganizationEventsData,
  ListOrganizationEventsResponse,
  RetrieveProjectTraceItemResponse,
} from "@sentry/api";
import {
  type MatchQuery,
  matchSearch,
  parseMatchQuery,
  type SearchFieldTypes,
  type SearchFieldValue,
  hasFilterOn,
  takeFilterValues,
} from "@sentry/toolkit-core/search-match";
import { statsPeriodToSeconds } from "@sentry/toolkit-core/stats-period";
import type { Hono } from "hono";
import { omitUndefined } from "../../lib/omit-undefined.js";
import { tryParseTimestamp } from "../../lib/time-range.js";
import { LOCAL_ORG } from "../../lib/local-server.js";
import { logger } from "../../lib/logger.js";
import type { ParsedReceiverEnvelope } from "./envelope.js";
import type { ReceiverBuffer } from "./receiver-ingest.js";
import type { LocalSession, LocalSessionStore } from "./session-store.js";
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

type SpanQuery = ListOrganizationEventsData["query"];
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

/** Sentry's attribute names for the fields of a span record. */
const SPAN_FIELD_TYPES: Readonly<Record<string, string>> = {
  id: "string",
  trace: "string",
  parent_span: "string",
  transaction: "string",
  "span.op": "string",
  description: "string",
  "span.description": "string",
  "span.status": "string",
  "span.duration": "duration",
  timestamp: "date",
  project: "string",
  is_transaction: "boolean",
};

/** Types of the span fields that search values parse as, not as text. */
const SPAN_SEARCH_TYPES: SearchFieldTypes = {
  boolean: ["is_transaction"],
  duration: ["span.duration"],
  date: ["timestamp"],
};

/** Deprecated search names some SDKs still send, mapped to their attribute. */
const ATTRIBUTE_ALIASES: Readonly<Record<string, string>> = {
  "http.method": "http.request.method",
  "http.status_code": "http.response.status_code",
  environment: "sentry.environment",
  release: "sentry.release",
};

function detail(status: number, message: string): LocalApiResponse<never> {
  return { status, body: { detail: message } };
}

/** The answer for a route the daemon doesn't serve. */
export function notServed(method: string, path: string): LocalApiResponse {
  return detail(
    404,
    `Sentry Local does not serve ${method} ${path}. Organization '@local' supports only trace list and trace view.`,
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
  return detail(404, `Local session '${reference}' was not found.`);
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
// GET /organizations/{org}/events/?dataset=spans
// ---------------------------------------------------------------------------

/** Search value of a span record's field: dates and durations in milliseconds. */
function searchField(
  span: LocalSpanRecord,
  project: string,
  key: string,
): SearchFieldValue {
  switch (key) {
    case "id":
    case "span_id":
      return span.spanId;
    case "trace":
    case "trace_id":
      return span.traceId;
    case "parent_span":
      return span.parentSpanId;
    case "span.op":
      return span.op;
    case "description":
    case "span.description":
    case "span.name":
    case "message":
      return span.description;
    case "transaction":
      return span.transaction;
    case "span.status":
      return span.status;
    case "is_transaction":
      return span.isTransaction;
    case "span.duration":
      return span.end === undefined
        ? undefined
        : (span.end - span.start) * 1000;
    case "timestamp":
      return span.start * 1000;
    case "project":
      return project;
    case "platform":
      return span.platform;
    case "sdk.name":
      return span.sdkName;
    default:
      return (
        span.attributes[key] ?? span.attributes[ATTRIBUTE_ALIASES[key] ?? ""]
      );
  }
}

/**
 * Values of fields Sentry always sets on a span, for a span that has none:
 * an unnamed span, or one the SDK sent without an end.
 */
const ROW_DEFAULTS: Record<string, LocalAttributeValue> = {
  transaction: "",
  "span.duration": 0,
};

/** Response value of a field: like {@link searchField}, with ISO dates. */
function rowField(
  span: LocalSpanRecord,
  project: string,
  key: string,
): LocalAttributeValue | null {
  if (key === "timestamp") {
    return new Date(span.start * 1000).toISOString();
  }
  return searchField(span, project, key) ?? ROW_DEFAULTS[key] ?? null;
}

/** Keys whose values are numbers in any span, so comparisons parse on them. */
function numericKeys(spans: readonly LocalSpanRecord[]): Set<string> {
  const keys = new Set<string>();
  for (const span of spans) {
    for (const [key, value] of Object.entries(span.attributes)) {
      if (typeof value === "number") keys.add(key);
    }
  }
  for (const [alias, attribute] of Object.entries(ATTRIBUTE_ALIASES)) {
    if (keys.has(attribute)) keys.add(alias);
  }
  return keys;
}

/** Earliest and latest span start, in milliseconds, from the time params. */
function timeWindow(
  query: SpanQuery,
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

/** `-field` sorts descending; ties sort by span ID for stable pages. */
function sortSpans(
  rows: { span: LocalSpanRecord; project: string }[],
  sort: string | undefined,
): void {
  const descending = sort?.startsWith("-") ?? true;
  const key = sort ? sort.replace(/^-/, "") : "timestamp";
  rows.sort((a, b) => {
    const left = searchField(a.span, a.project, key);
    const right = searchField(b.span, b.project, key);
    let order = 0;
    if (typeof left === "number" && typeof right === "number") {
      order = left - right;
    } else {
      order = String(left ?? "").localeCompare(String(right ?? ""));
    }
    if (descending) order = -order;
    return order || a.span.spanId.localeCompare(b.span.spanId);
  });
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
  query: SpanQuery,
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

/**
 * Span search, as `trace list` (`is_transaction:true`) and `span list` send
 * it: `field`, `query`, `sort` on one field, `per_page`, `cursor`, and
 * `statsPeriod` or `start`/`end`. Other datasets are not served.
 */
export function listEvents(
  source: LocalApiSource,
  params: { org: string; url: string; query: SpanQuery; now?: number },
): LocalApiResponse<ListOrganizationEventsResponse> {
  const refused = wrongOrg(params.org);
  if (refused) return refused;
  const { query } = params;
  if (query.dataset !== "spans") {
    return detail(
      400,
      `Sentry Local only searches dataset 'spans', not '${query.dataset}'.`,
    );
  }
  const now = params.now ?? Date.now();
  const window = timeWindow(query, now);
  if (!window) return detail(400, "Invalid time range.");

  let parsed: MatchQuery;
  try {
    parsed = parseMatchQuery(query.query ?? "", SPAN_SEARCH_TYPES);
  } catch (error) {
    return detail(400, error instanceof Error ? error.message : String(error));
  }
  const selection = selectSessions(source, query, parsed);
  if ("error" in selection) return selection.error;

  const candidates = selection.sessions.flatMap((session) => {
    const project = sessionReference(source, session);
    // A `project:` filter names a session by its name or its ID.
    const names = [project, session.id];
    return collectSpanRecords(source.envelopes(session.id)).map((span) => ({
      span,
      project,
      names,
    }));
  });
  // Parse again with the numeric attributes the spans have, so comparisons
  // on them read as numbers.
  const rest = parseMatchQuery(
    selection.rest.map((token) => token.text).join(""),
    {
      ...SPAN_SEARCH_TYPES,
      numeric: numericKeys(candidates.map(({ span }) => span)),
    },
  );
  const rows = candidates.filter(({ span, project, names }) => {
    const start = span.start * 1000;
    return (
      start >= window.from &&
      start <= window.to &&
      matchSearch(
        rest,
        (key) => (key === "project" ? names : searchField(span, project, key)),
        { now },
      )
    );
  });
  sortSpans(rows, query.sort);

  const perPage = Math.min(query.per_page ?? DEFAULT_PER_PAGE, MAX_PER_PAGE);
  const offset = cursorOffset(query.cursor);
  const page = rows.slice(offset, offset + perPage);
  const fields = query.field;
  return {
    status: 200,
    headers: {
      Link: linkHeader(
        params.url,
        offset,
        perPage,
        offset + perPage < rows.length,
      ),
    },
    body: {
      data: page.map(({ span, project }) =>
        Object.fromEntries(
          fields.map((field) => [field, rowField(span, project, field)]),
        ),
      ),
      meta: {
        fields: Object.fromEntries(
          fields.map((field) => [field, SPAN_FIELD_TYPES[field] ?? "string"]),
        ),
        units: { "span.duration": "millisecond" },
        dataset: "spans",
      },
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
        ? searchField(record, context.project, name)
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

/**
 * Every attribute of one span. The span is looked up by trace and span ID in
 * every session, since the project of a span in `trace view` is a session
 * name that newer sessions may reuse. Only `item_type=spans` is served.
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
  if (params.itemType !== "spans") {
    return detail(400, `Sentry Local only serves item_type 'spans'.`);
  }
  for (const session of source.sessions()) {
    const span = collectSpanRecords(source.envelopes(session.id)).find(
      (record) =>
        record.spanId === params.itemId &&
        record.traceId === params.traceId.toLowerCase(),
    );
    if (!span) continue;
    const core: [string, LocalAttributeValue | undefined][] = [
      ["span.op", span.op],
      ["span.description", span.description],
      ["span.status", span.status],
      ["transaction", span.transaction],
      ["is_transaction", span.isTransaction],
      ["parent_span", span.parentSpanId],
    ];
    return {
      status: 200,
      body: {
        itemId: span.spanId,
        timestamp: new Date(span.start * 1000).toISOString(),
        attributes: [
          ...core.flatMap(([name, value]) =>
            value === undefined ? [] : [typedAttribute(name, value)],
          ),
          ...Object.entries(span.attributes).map(([name, value]) =>
            typedAttribute(name, value),
          ),
        ],
        meta: {},
        links: null,
      },
    };
  }
  return detail(404, `Span '${params.itemId}' was not found in Sentry Local.`);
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
  app.get(`${API_PREFIX}/organizations/:org/events/`, (c) => {
    const perPage = c.req.query("per_page");
    return respond(
      listEvents(source, {
        org: c.req.param("org"),
        url: c.req.url,
        query: {
          dataset: c.req.query("dataset") as SpanQuery["dataset"],
          field: c.req.queries("field") ?? [],
          ...omitUndefined({
            query: c.req.query("query"),
            sort: c.req.query("sort"),
            per_page: perPage === undefined ? undefined : Number(perPage),
            cursor: c.req.query("cursor"),
            statsPeriod: c.req.query("statsPeriod"),
            start: c.req.query("start"),
            end: c.req.query("end"),
            project: c.req.queries("project"),
          }),
        },
      }),
    );
  });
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
  // GET only: a receiver ingests envelopes at POST /api/<project>/envelope/.
  app.get(`${API_PREFIX}/*`, (c) =>
    respond(notServed(c.req.method, new URL(c.req.url).pathname)),
  );
}
