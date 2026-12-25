/**
 * The Sentry API routes the Local daemon serves for organization `@local`.
 * Envelopes arrive over the real ingest path; the handlers are called
 * directly, and once through HTTP for the mount and the Link header.
 */

import {
  vGetOrganizationIssueEventResponse,
  vGetOrganizationIssueResponse,
  vGetProjectEventResponse,
  vListOrganizationEventsResponse,
  vListOrganizationIssueEventsResponse,
  vListOrganizationIssuesResponse,
  vListOrganizationTraceLogsResponse,
  vResolveOrganizationEventIdResponse,
  vRetrieveProjectTraceItemResponse,
} from "@sentry/api/valibot";
import { safeParse } from "valibot";
import { describe, expect, test } from "vitest";
import { createLocalControlPlane } from "../../../src/commands/local/control-plane.js";
import { createLocalRetentionBuffer } from "../../../src/commands/local/retention-buffer.js";
import { buildApp } from "../../../src/commands/local/server.js";
import { createLocalSessionStore } from "../../../src/commands/local/session-store.js";
import {
  getIssue,
  getLatestIssueEvent,
  getProject,
  getProjectEvent,
  getTrace,
  getTraceItem,
  listEvents,
  listIssueEvents,
  listIssues,
  listTraceLogs,
  type LocalApiSource,
  resolveEventId,
  sessionStoreSource,
} from "../../../src/commands/local/sentry-api.js";
import {
  buildEventSearchUrl,
  buildIssueUrl,
  buildLogsUrl,
  buildTraceUrl,
} from "../../../src/lib/sentry-page-urls.js";
import { withSentryBaseUrl } from "../../../src/lib/sentry-urls.js";
import {
  DetailedLogsResponseSchema,
  TransactionsResponseSchema,
} from "../../../src/types/sentry.js";
import { at } from "../../helpers.js";

const CONTROL_TOKEN = "control-token";
const TRACE_ID = "aaaaaaaa000000000000000000000001";
const NOW = 1_700_000_100_000;
const T0 = NOW / 1000 - 60;

/** What makes `body` differ from an `@sentry/api` response schema, if anything. */
function schemaIssues(
  schema: Parameters<typeof safeParse>[0],
  body: unknown,
): string[] | undefined {
  return safeParse(schema, body).issues?.map(
    (issue) => `${issue.path?.map((p) => p.key).join(".")}: ${issue.message}`,
  );
}

/** An envelope with one item, as an SDK sends it. */
function envelope(type: string, payload: Record<string, unknown>): string {
  return `{}\n${JSON.stringify({ type })}\n${JSON.stringify(payload)}`;
}

const checkout = envelope("transaction", {
  event_id: "e1",
  transaction: "POST /checkout",
  platform: "node",
  sdk: { name: "sentry.javascript.node" },
  start_timestamp: T0,
  timestamp: T0 + 0.4,
  tags: { region: "eu" },
  contexts: {
    trace: {
      trace_id: TRACE_ID,
      span_id: "a000000000000001",
      op: "http.server",
      status: "internal_error",
      data: { "http.response.status_code": 500 },
    },
  },
  spans: [
    {
      span_id: "a000000000000002",
      parent_span_id: "a000000000000001",
      op: "db",
      description: "SELECT * FROM carts",
      start_timestamp: T0 + 0.01,
      timestamp: T0 + 0.05,
      data: { "db.system": "postgresql" },
    },
  ],
});

const worker = envelope("span", {
  items: [
    {
      trace_id: TRACE_ID,
      span_id: "b000000000000001",
      parent_span_id: "a000000000000001",
      is_segment: true,
      name: "charge card",
      start_timestamp: T0 + 0.1,
      end_timestamp: T0 + 0.12,
      status: "ok",
      attributes: { "sentry.op": { type: "string", value: "queue.task" } },
    },
  ],
});

const users = envelope("transaction", {
  event_id: "e2",
  transaction: "GET /users",
  start_timestamp: T0 + 40,
  timestamp: T0 + 40.02,
  contexts: {
    trace: {
      trace_id: "cccccccc000000000000000000000002",
      span_id: "c000000000000001",
      op: "http.server",
      data: { "http.response.status_code": 200 },
    },
  },
});

/** Two logs of the checkout trace, then one that names no trace. */
const logs = envelope("log", {
  items: [
    {
      trace_id: TRACE_ID,
      span_id: "a000000000000002",
      timestamp: T0 + 0.02,
      level: "error",
      severity_number: 17,
      body: "query failed",
      attributes: {
        "db.rows": { type: "integer", value: 500 },
        "code.line.number": { type: "integer", value: 42 },
        "sentry.environment": { type: "string", value: "dev" },
        "sentry.sdk.name": { type: "string", value: "sentry.python" },
      },
    },
    {
      trace_id: TRACE_ID,
      timestamp: T0 + 0.02,
      level: "info",
      body: "retrying",
      attributes: { "db.rows": { type: "integer", value: 99 } },
    },
    { timestamp: T0 + 1, level: "warn", body: "cache cold" },
  ],
});

const ERROR_ID = "E".repeat(32);

const failure = envelope("event", {
  event_id: ERROR_ID,
  timestamp: T0 + 0.3,
  platform: "python",
  level: "fatal",
  environment: "dev",
  release: "shop@1.0.0",
  transaction: "POST /checkout",
  sdk: { name: "sentry.python", version: "2.0.0" },
  tags: [["region", "eu"]],
  user: { id: 7 },
  extra: { cart: [1, 2] },
  contexts: { trace: { trace_id: TRACE_ID, span_id: "a000000000000002" } },
  exception: {
    values: [
      {
        type: "KeyError",
        value: "card",
        stacktrace: {
          frames: [
            {
              filename: "pay.py",
              function: "pay",
              lineno: 2,
              pre_context: ["def pay(order):"],
              context_line: "    order['card']",
              in_app: true,
            },
          ],
        },
      },
    ],
  },
});

const notice = envelope("event", {
  event_id: "f".repeat(32),
  timestamp: T0 + 5,
  level: "warning",
  message: "cache cold\n\nkey: cart",
});

async function sessionWith(...bodies: string[]) {
  const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
  await ingest(plane, "web", bodies);
  return { plane, source: sessionStoreSource(plane.sessionStore) };
}

/** Start a session labeled `label` on `plane` and send it `bodies`. */
async function ingest(
  plane: ReturnType<typeof createLocalControlPlane>,
  label: string,
  bodies: readonly string[],
  processName?: string,
) {
  const created = await plane.app.request("/_local/v1/sessions", {
    method: "POST",
    headers: { Authorization: `Bearer ${CONTROL_TOKEN}` },
    body: JSON.stringify({ label, cwd: `/${label}` }),
  });
  const { ingestUrl } = (await created.json()) as { ingestUrl: string };
  await send(
    plane,
    processName ? `${ingestUrl}/process/${processName}` : ingestUrl,
    bodies,
  );
  return ingestUrl;
}

/** Send envelopes to a session, in order. */
async function send(
  plane: ReturnType<typeof createLocalControlPlane>,
  ingestUrl: string,
  bodies: readonly string[],
) {
  for (const body of bodies) {
    // oxlint-disable-next-line no-await-in-loop -- envelopes arrive in order
    const response = await plane.app.request(ingestUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-sentry-envelope" },
      body,
    });
    expect(response.status).toBe(200);
  }
}

const TRACE_LIST = {
  dataset: "spans" as const,
  field: [
    "trace",
    "id",
    "transaction",
    "timestamp",
    "span.duration",
    "project",
  ],
  statsPeriod: "7d",
  sort: "-timestamp",
};

describe("listEvents", () => {
  test("lists transactions of the named session, newest first", async () => {
    const { source } = await sessionWith(checkout, worker, users);
    const result = listEvents(source, {
      org: "@local",
      url: "http://localhost:8969/api/0/organizations/@local/events/",
      now: NOW,
      query: { ...TRACE_LIST, query: "is_transaction:true project:web" },
    });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      data: [
        { transaction: "GET /users", project: "web" },
        { transaction: "charge card", project: "web" },
        {
          trace: TRACE_ID,
          id: "a000000000000001",
          transaction: "POST /checkout",
          project: "web",
          timestamp: new Date(T0 * 1000).toISOString(),
        },
      ],
      meta: { fields: { "span.duration": "duration", timestamp: "date" } },
    });
  });

  test("fills the name and duration of a root span sent without them", async () => {
    const bare = envelope("span", {
      items: [
        {
          trace_id: "dddddddd000000000000000000000003",
          span_id: "d000000000000001",
          is_segment: true,
          start_timestamp: T0 + 50,
        },
      ],
    });
    const { source } = await sessionWith(bare);
    const result = listEvents(source, {
      org: "@local",
      url: "http://localhost:8969/api/0/organizations/@local/events/",
      now: NOW,
      query: { ...TRACE_LIST, query: "is_transaction:true" },
    });
    expect(result.body).toMatchObject({
      data: [{ id: "d000000000000001", transaction: "", "span.duration": 0 }],
    });
    expect(safeParse(TransactionsResponseSchema, result.body).success).toBe(
      true,
    );
  });

  test("scopes by project ID, which an all-digit session name is sent as", async () => {
    const { plane, source } = await sessionWith(checkout);
    await ingest(plane, "123", [users]);
    await ingest(plane, "456", [worker]);
    const run = (project: string[]) =>
      listEvents(source, {
        org: "@local",
        url: "http://localhost:8969/api/0/organizations/@local/events/",
        now: NOW,
        query: { ...TRACE_LIST, query: "is_transaction:true", project },
      });
    expect(run(["123"]).body).toMatchObject({
      data: [{ transaction: "GET /users", project: "123" }],
    });
    expect(run(["999"]).status).toBe(404);
  });

  test.each(["spanQuery", "logQuery", "metricQuery"])(
    "refuses a cross event query in %s instead of ignoring it",
    async (param) => {
      const { source } = await sessionWith(checkout);
      const result = listEvents(source, {
        org: "@local",
        url: "http://localhost:8969/api/0/organizations/@local/events/",
        now: NOW,
        query: { ...TRACE_LIST, [param]: ["severity:error"] },
      });
      expect(result).toMatchObject({
        status: 400,
        body: {
          detail: "Sentry Local does not support cross event queries.",
        },
      });
    },
  );

  test("reads a session named twice once", async () => {
    const { source } = await sessionWith(checkout, users);
    const result = listEvents(source, {
      org: "@local",
      url: "http://localhost:8969/api/0/organizations/@local/events/",
      now: NOW,
      // `trace list @local/web -q project:web` sends the project twice.
      query: {
        ...TRACE_LIST,
        query: "is_transaction:true project:web project:web",
      },
    });
    expect(
      (result.body as unknown as { data: { transaction: string }[] }).data.map(
        (row) => row.transaction,
      ),
    ).toEqual(["GET /users", "POST /checkout"]);
  });

  test("reads every session a grouped, OR, or negated project filter can match", async () => {
    // A clock that moves on, so `web` is always the newest session.
    let now = NOW;
    const plane = createLocalControlPlane({
      controlToken: CONTROL_TOKEN,
      sessionStore: createLocalSessionStore({ now: () => now++ }),
    });
    const source = sessionStoreSource(plane.sessionStore);
    await ingest(plane, "api", [checkout]);
    await ingest(plane, "web", [users]);
    const names = (query: string) =>
      (
        listEvents(source, {
          org: "@local",
          url: "http://localhost:8969/api/0/organizations/@local/events/",
          now: NOW,
          query: { ...TRACE_LIST, query: `is_transaction:true ${query}` },
        }).body as unknown as { data: { transaction: string }[] }
      ).data.map((row) => row.transaction);

    const both = ["GET /users", "POST /checkout"];
    expect(names("project:[api,web]")).toEqual(both);
    expect(names("(project:api OR project:web)")).toEqual(both);
    expect(names("project:api OR project:web")).toEqual(both);
    expect(names("(project:api)")).toEqual(["POST /checkout"]);
    expect(names("!project:web")).toEqual(["POST /checkout"]);
    expect(names("(project:api OR transaction:nope)")).toEqual([
      "POST /checkout",
    ]);
    // A session matches by ID too.
    const api = source.find("api")?.id;
    expect(names(`(project:${api} OR project:nope)`)).toEqual([
      "POST /checkout",
    ]);
    // Without a project filter, only the newest session.
    expect(names("(transaction:GET* OR transaction:POST*)")).toEqual([
      "GET /users",
    ]);

    // A reused name means the newest session with it, as in `project:[...]`.
    await ingest(plane, "api", []);
    expect(names("(project:api OR project:web)")).toEqual(["GET /users"]);
    expect(names(`(project:${api} OR project:web)`)).toEqual(both);
  });

  test("lists a span sent by both an SDK and an OTLP exporter once", async () => {
    // The OTLP copy of the checkout transaction's root span.
    const otlpCopy = envelope("span", {
      items: [
        {
          trace_id: TRACE_ID,
          span_id: "a000000000000001",
          is_segment: true,
          name: "POST /checkout",
          start_timestamp: T0,
          end_timestamp: T0 + 0.4,
          status: "error",
          attributes: { "service.name": { type: "string", value: "shop" } },
        },
      ],
    });
    for (const bodies of [
      [checkout, otlpCopy],
      [otlpCopy, checkout],
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one session per order
      const { source } = await sessionWith(...bodies);
      const { body } = listEvents(source, {
        org: "@local",
        url: "http://localhost:8969/api/0/organizations/@local/events/",
        now: NOW,
        query: {
          ...TRACE_LIST,
          field: ["id", "transaction", "region", "service.name"],
          query: "is_transaction:true",
        },
      });
      // One row, with what each copy alone knows.
      expect(body).toMatchObject({
        data: [
          {
            id: "a000000000000001",
            transaction: "POST /checkout",
            region: "eu",
            "service.name": "shop",
          },
        ],
      });
      expect((body as { data: unknown[] }).data).toHaveLength(1);
    }
  });

  test("prefers the SDK's values over OTLP's, whichever arrived last", async () => {
    const sdkSpan = {
      trace_id: TRACE_ID,
      span_id: "a000000000000009",
      op: "http.client",
      description: "GET http://127.0.0.1:3000/users",
      status: "internal_error",
      start_timestamp: T0,
      timestamp: T0 + 0.1,
    };
    const otlpPayload = JSON.stringify({
      items: [
        {
          trace_id: TRACE_ID,
          span_id: "a000000000000009",
          name: "GET",
          status: "error",
          start_timestamp: T0,
          end_timestamp: T0 + 0.1,
        },
      ],
    });
    const sdk = envelope("span", sdkSpan);
    const otlp = `{}\n{"type":"span","otlp":true}\n${otlpPayload}`;
    for (const bodies of [
      [sdk, otlp],
      [otlp, sdk],
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one session per order
      const { source } = await sessionWith(...bodies);
      const { body } = listEvents(source, {
        org: "@local",
        url: "http://localhost:8969/api/0/organizations/@local/events/",
        now: NOW,
        query: {
          ...TRACE_LIST,
          field: ["span.description", "span.status"],
          query: "",
        },
      });
      expect(body).toMatchObject({
        data: [
          {
            "span.description": sdkSpan.description,
            "span.status": sdkSpan.status,
          },
        ],
      });
    }
  });

  test("evaluates the query, sort, and page", async () => {
    const { source } = await sessionWith(checkout, worker, users);
    const run = (query: string, extra: Record<string, unknown> = {}) =>
      listEvents(source, {
        org: "@local",
        url: "http://localhost:8969/api/0/organizations/@local/events/",
        now: NOW,
        query: { ...TRACE_LIST, query, ...extra },
      });
    const names = (query: string, extra?: Record<string, unknown>) =>
      (
        run(query, extra).body as unknown as { data: { transaction: string }[] }
      ).data.map((row) => row.transaction);

    expect(names("is_transaction:true span.duration:>100ms")).toEqual([
      "POST /checkout",
    ]);
    expect(
      names("is_transaction:true http.response.status_code:>=500"),
    ).toEqual(["POST /checkout"]);
    expect(names("is_transaction:true region:eu")).toEqual(["POST /checkout"]);
    // An alias compares as a number when its attribute is one: "500" sorts
    // before "99" as text.
    expect(names("http.status_code:>99 http.status_code:<1000")).toEqual([
      "GET /users",
      "POST /checkout",
    ]);
    expect(names("is_transaction:true !has:region")).toEqual([
      "GET /users",
      "charge card",
    ]);
    expect(names("span.op:[db,queue.task]")).toEqual([
      "charge card",
      "POST /checkout",
    ]);
    expect(names("carts")).toEqual(["POST /checkout"]);
    expect(
      names("is_transaction:true", { sort: "-span.duration", per_page: 2 }),
    ).toEqual(["POST /checkout", "GET /users"]);
    expect(
      run("is_transaction:true", { per_page: 2 }).headers?.["Link"],
    ).toContain('rel="next"; results="true"; cursor="0:2:0"');
    expect(
      names("is_transaction:true", { per_page: 2, cursor: "0:2:0" }),
    ).toEqual(["POST /checkout"]);
    expect(names("is_transaction:true", { statsPeriod: "30s" })).toEqual([
      "GET /users",
    ]);
  });

  test("refuses what it can't serve", async () => {
    const { source } = await sessionWith(checkout);
    const base = { url: "http://localhost/", now: NOW };
    expect(
      listEvents(source, {
        ...base,
        org: "@local",
        query: { ...TRACE_LIST, query: "project:nope" },
      }),
    ).toMatchObject({ status: 404 });
    expect(
      listEvents(source, {
        ...base,
        org: "@local",
        query: { ...TRACE_LIST, query: "count():>1" },
      }),
    ).toMatchObject({ status: 400 });
    expect(
      listEvents(source, {
        ...base,
        org: "@local",
        query: { ...TRACE_LIST, dataset: "tracemetrics" },
      }),
    ).toMatchObject({ status: 400 });
    expect(
      listEvents(source, { ...base, org: "acme", query: TRACE_LIST }),
    ).toMatchObject({ status: 404 });
  });
});

test("finds spans, logs, and errors by the process that sent them", async () => {
  const { plane, source } = await sessionWith(users);
  const named = envelope("log", {
    items: [
      {
        timestamp: T0,
        body: "named by the app",
        attributes: { "service.name": { type: "string", value: "billing" } },
      },
    ],
  });
  const error = envelope("event", { message: "boom", timestamp: T0 });
  await ingest(plane, "shop", [checkout, logs, named, error], "api");
  const count = (dataset: "spans" | "logs" | "errors", query: string) =>
    (
      listEvents(source, {
        org: "@local",
        url: "http://localhost:8969/api/0/organizations/@local/events/",
        now: NOW,
        query: { dataset, field: ["trace"], query, project: ["-1"] },
      }).body as { data: unknown[] }
    ).data.length;
  expect(count("spans", "process:api")).toBe(2);
  expect(count("spans", "!has:process")).toBe(1);
  // Whatever the app calls itself, which stays what it sent.
  expect(count("logs", "process:api")).toBe(4);
  expect(count("logs", "service.name:billing")).toBe(1);
  expect(count("logs", "service.name:api")).toBe(0);
  expect(count("errors", "process:api")).toBe(1);
});

describe("logs", () => {
  const LOG_VIEW = {
    dataset: "logs" as const,
    field: [
      "sentry.item_id",
      "trace",
      "severity",
      "timestamp",
      "timestamp_precise",
      "message",
      "project",
      "environment",
      "release",
      "sdk.name",
      "span_id",
      "code.line.number",
    ],
  };
  const URL = "http://localhost:8969/api/0/organizations/@local/events/";

  async function logSession() {
    const { plane, source } = await sessionWith(checkout, logs);
    const run = (query: string, extra: Record<string, unknown> = {}) =>
      listEvents(source, {
        org: "@local",
        url: URL,
        now: NOW,
        query: { ...LOG_VIEW, query, ...extra },
      });
    const rows = (query: string, extra?: Record<string, unknown>) =>
      (run(query, extra).body as { data: Record<string, unknown>[] }).data;
    return { plane, source, run, rows };
  }
  const messages = (rows: Record<string, unknown>[]) =>
    rows.map((row) => row["message"]);

  test("searches logs by severity, text, attributes, and trace", async () => {
    const { rows } = await logSession();
    // Newest first. Logs of the same time keep the order they were sent in.
    const all = ["cache cold", "retrying", "query failed"];
    expect(messages(rows("project:web"))).toEqual(all);
    expect(messages(rows("", { sort: "timestamp" }))).toEqual(all.toReversed());
    expect(messages(rows("severity:error"))).toEqual(["query failed"]);
    expect(messages(rows("cold"))).toEqual(["cache cold"]);
    expect(messages(rows("db.rows:>100"))).toEqual(["query failed"]);
    expect(messages(rows(`trace:${TRACE_ID}`))).toEqual([
      "retrying",
      "query failed",
    ]);
    const precise = rows("severity:error")[0]?.["timestamp_precise"];
    expect(messages(rows(`timestamp_precise:>${String(precise)}`))).toEqual([
      "cache cold",
    ]);
  });

  test("gives a log an ID that finds it again, with its attributes", async () => {
    const { plane, source, run, rows } = await logSession();
    const ids = rows("").map((row) => row["sentry.item_id"]);
    expect(new Set(ids).size).toBe(3);
    const id = String(rows("severity:error")[0]?.["sentry.item_id"]);
    expect(id).toMatch(/^[0-9a-f]{12}8[0-9a-f]{19}$/);

    // `log view @local/<log-id>` reads every session, not only the newest.
    await ingest(plane, "newer", []);
    const viewed = run(`sentry.item_id:[${id}]`, { project: ["-1"] });
    expect(viewed.body).toMatchObject({
      data: [
        {
          message: "query failed",
          project: "web",
          environment: "dev",
          release: null,
          "sdk.name": "sentry.python",
          "code.line.number": "42",
        },
      ],
    });
    expect(safeParse(DetailedLogsResponseSchema, viewed.body).success).toBe(
      true,
    );
    expect(
      getTraceItem(source, {
        org: "@local",
        itemId: id,
        traceId: TRACE_ID,
        itemType: "logs",
      }),
    ).toMatchObject({
      status: 200,
      body: {
        itemId: id,
        attributes: expect.arrayContaining([
          { name: "severity", type: "str", value: "error" },
          { name: "db.rows", type: "int", value: 500 },
        ]),
      },
    });
  });

  test("lists a trace's logs from every session, or the one the query names", async () => {
    const { plane, source } = await logSession();
    await ingest(plane, "worker", [
      envelope("log", {
        items: [{ trace_id: TRACE_ID, timestamp: T0 + 2, body: "charged" }],
      }),
    ]);
    const run = (query?: string) =>
      listTraceLogs(source, {
        org: "@local",
        url: URL,
        now: NOW,
        query: {
          traceId: [TRACE_ID.toUpperCase()],
          sort: ["-timestamp"],
          ...(query && { query }),
        },
      });
    const list = (query?: string) =>
      messages((run(query).body as { data: Record<string, unknown>[] }).data);
    expect(list()).toEqual(["charged", "retrying", "query failed"]);
    expect(list("project:web severity:error")).toEqual(["query failed"]);
    expect(list("project:worker")).toEqual(["charged"]);
    expect(
      safeParse(vListOrganizationTraceLogsResponse, run().body).issues,
    ).toBe(undefined);
  });

  test("refuses to compare severities, which would find nothing", async () => {
    const { run, rows } = await logSession();
    for (const query of [
      "severity:>=warn",
      "!severity:<error",
      "db.rows:>1 (severity:>info OR severity:fatal)",
    ]) {
      expect(run(query), query).toMatchObject({
        status: 400,
        body: {
          detail: expect.stringContaining("severity:[warn,error,fatal]"),
        },
      });
    }
    expect(messages(rows("severity:[warn,error,fatal]"))).toEqual([
      "cache cold",
      "query failed",
    ]);
  });

  test("refuses aggregates", async () => {
    const { run } = await logSession();
    expect(run("", { field: ["severity", "count()"] })).toMatchObject({
      status: 400,
      body: { detail: expect.stringContaining("count()") },
    });
    expect(run("", { sort: "-count()" }).status).toBe(400);
  });
});

describe("events", () => {
  test("searches errors and messages by their plain fields", async () => {
    const { source } = await sessionWith(checkout, failure, notice);
    const search = (query: string, field = ["id", "title"]) =>
      listEvents(source, {
        org: "@local",
        url: "http://localhost:8969/api/0/organizations/@local/events/",
        now: NOW,
        query: { dataset: "errors", field, query, sort: "-timestamp" },
      });
    const error = { id: "e".repeat(32), title: "KeyError: card" };
    const message = { id: "f".repeat(32), title: "cache cold" };
    // The transaction is not an error.
    expect(search("project:web").body).toMatchObject({
      data: [message, error],
    });
    for (const query of [
      "error.type:KeyError",
      "level:fatal",
      "environment:dev region:eu",
      `trace:${TRACE_ID}`,
      "card",
    ]) {
      expect(search(query).body, query).toMatchObject({ data: [error] });
    }
    expect(search("cold").body).toMatchObject({ data: [message] });
    expect(search("level:>=warning")).toMatchObject({
      status: 400,
      body: { detail: expect.stringContaining("level:[warning,error,fatal]") },
    });
    expect(search("", ["title", "count()"])).toMatchObject({
      status: 400,
      body: { detail: expect.stringContaining("such as id, title") },
    });
  });

  test("returns an event in the shape Sentry does", async () => {
    const { source } = await sessionWith(checkout, failure);
    const params = { org: "@local", project: "web" };
    const found = getProjectEvent(source, { ...params, eventId: ERROR_ID });
    expect(found).toMatchObject({
      status: 200,
      body: {
        eventID: "e".repeat(32),
        type: "error",
        title: "KeyError: card",
        culprit: "POST /checkout",
        dateCreated: new Date((T0 + 0.3) * 1000).toISOString(),
        groupID: expect.stringMatching(/^\d{12}$/),
        context: { cart: [1, 2] },
        contexts: { trace: { trace_id: TRACE_ID } },
        entries: [
          {
            type: "exception",
            data: {
              values: [
                {
                  type: "KeyError",
                  stacktrace: {
                    frames: [
                      {
                        lineNo: 2,
                        context: [
                          [1, "def pay(order):"],
                          [2, "    order['card']"],
                        ],
                      },
                    ],
                  },
                },
              ],
            },
          },
        ],
      },
    });
    expect(
      (found.body as { tags: { key: string; value: string }[] }).tags,
    ).toEqual(
      expect.arrayContaining([
        { key: "level", value: "fatal" },
        { key: "environment", value: "dev" },
        { key: "region", value: "eu" },
      ]),
    );
    expect(
      getProjectEvent(source, { ...params, eventId: "0".repeat(32) }).status,
    ).toBe(404);
  });

  test("finds the session that holds an event", async () => {
    const { plane, source } = await sessionWith(failure);
    await ingest(plane, "api", [notice]);
    expect(
      resolveEventId(source, { org: "@local", eventId: ERROR_ID }),
    ).toMatchObject({
      status: 200,
      body: { organizationSlug: "@local", projectSlug: "web" },
    });
    expect(
      resolveEventId(source, { org: "@local", eventId: "0".repeat(32) }).status,
    ).toBe(404);
  });
});

describe("issues", () => {
  const params = { org: "@local", url: "http://localhost/", now: NOW };

  /** A `KeyError` from one place, or a `TypeError` from another. */
  function crash(
    kind: "KeyError" | "TypeError",
    second: number,
    extra: Record<string, unknown> = {},
  ) {
    return envelope("event", {
      event_id: `${kind === "KeyError" ? "a" : "b"}${second}`.padEnd(32, "0"),
      timestamp: T0 + second,
      platform: "python",
      exception: {
        values: [
          {
            type: kind,
            value: `order ${second}`,
            mechanism: { type: "wsgi", handled: false },
            stacktrace: {
              frames: [
                {
                  filename: "pay.py",
                  function: kind,
                  lineno: second,
                  in_app: true,
                },
              ],
            },
          },
        ],
      },
      ...extra,
    });
  }

  /** Two sessions: `api` with a crash, then `web` with three issues. */
  async function captured() {
    const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
    await ingest(plane, "api", [crash("KeyError", 50)]);
    await ingest(plane, "web", [
      crash("KeyError", 1, { user: { id: 7 }, environment: "dev" }),
      crash("TypeError", 2),
      crash("KeyError", 3, { user: { id: 7 } }),
      crash("KeyError", 4, { user: { id: 8 }, environment: "ci" }),
      notice,
      checkout,
      logs,
    ]);
    const source = sessionStoreSource(plane.sessionStore);
    const list = (query: Parameters<typeof listIssues>[1]["query"] = {}) => {
      const { status, body, headers } = listIssues(source, {
        ...params,
        query,
      });
      const issues = (Array.isArray(body) ? body : []).map(
        ({ id, title, count, userCount }) => ({ id, title, count, userCount }),
      );
      return { status, body, headers, issues };
    };
    return { plane, source, list };
  }

  test("groups the newest session's errors and messages", async () => {
    const { list } = await captured();
    const { body, issues } = list();
    expect(issues).toMatchObject([
      { title: "cache cold", count: "1", userCount: undefined },
      { title: "KeyError: order 4", count: "3", userCount: 2 },
      { title: "TypeError: order 2", count: "1", userCount: undefined },
    ]);
    expect(at(body as unknown[], 1)).toMatchObject({
      shortId: `@local/${issues[1]?.id}`,
      status: "unresolved",
      level: "error",
      isUnhandled: true,
      assignedTo: null,
      priority: null,
      permalink: expect.stringMatching(
        /^http:\/\/localhost\/organizations\/@local\/issues\/\d+\/$/,
      ),
      project: { slug: "web" },
      firstSeen: new Date((T0 + 1) * 1000).toISOString(),
      lastSeen: new Date((T0 + 4) * 1000).toISOString(),
    });
  });

  test("keeps an issue's ID as events arrive, and apart from other sessions", async () => {
    const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
    const source = sessionStoreSource(plane.sessionStore);
    const ingestUrl = await ingest(plane, "web", [crash("KeyError", 1)]);
    const ids = (project: string) => {
      const { body } = listIssues(source, {
        ...params,
        query: { query: `project:${project}` },
      });
      return (body as { id: string; count: string }[]).map((issue) => [
        issue.count,
        issue.id,
      ]);
    };
    const before = ids("web");
    await send(plane, ingestUrl, [
      crash("KeyError", 9),
      crash("KeyError", 0.5),
    ]);
    expect(ids("web")).toEqual([["3", before[0]?.[1]]]);
    await ingest(plane, "api", [crash("KeyError", 1)]);
    expect(ids("api")[0]?.[1]).not.toBe(before[0]?.[1]);
  });

  test("searches events, and counts the ones that match", async () => {
    const { list } = await captured();
    for (const [query, expected] of [
      ["environment:dev", ["1 KeyError: order 4"]],
      ["order", ["3 KeyError: order 4", "1 TypeError: order 2"]],
      ["error.type:KeyError timesSeen:>2", ["3 KeyError: order 4"]],
      ["timesSeen:>3", []],
      ["is:unresolved level:warning", ["1 cache cold"]],
      ["!is:unresolved", []],
      ["status:[resolved,ignored]", []],
      [
        "project:[api,web] KeyError",
        ["1 KeyError: order 50", "3 KeyError: order 4"],
      ],
      [
        "age:-1h !level:warning",
        ["3 KeyError: order 4", "1 TypeError: order 2"],
      ],
      ["age:+1h", []],
    ] as const) {
      expect(
        list({ query }).issues.map(({ count, title }) => `${count} ${title}`),
        query,
      ).toEqual(expected);
    }
    const inWindow = list({
      query: "KeyError",
      start: new Date((T0 + 2) * 1000).toISOString(),
      end: new Date((T0 + 3) * 1000).toISOString(),
    });
    expect(inWindow.issues).toMatchObject([{ count: "1" }]);
  });

  test("sorts by last seen, first seen, and count, in pages", async () => {
    const { list } = await captured();
    const titles = (sort: string) =>
      list({ sort }).issues.map(({ title }) => title?.split(":")[0]);
    const byDate = ["cache cold", "KeyError", "TypeError"];
    expect(titles("date")).toEqual(byDate);
    expect(titles("recommended")).toEqual(byDate);
    expect(titles("new")).toEqual(["cache cold", "TypeError", "KeyError"]);
    expect(titles("freq")[0]).toBe("KeyError");

    const first = list({ per_page: 2 });
    expect(first.issues).toHaveLength(2);
    expect(first.headers?.["Link"]).toContain(
      'rel="next"; results="true"; cursor="0:2:0"',
    );
    expect(list({ per_page: 2, cursor: "0:2:0" }).issues).toMatchObject([
      { title: "TypeError: order 2" },
    ]);
  });

  test("refuses other states and sorts", async () => {
    const { list } = await captured();
    for (const query of ["is:resolved", "level:error (is:ignored OR a:b)"]) {
      expect(list({ query })).toMatchObject({
        status: 400,
        body: {
          detail: expect.stringMatching(
            /^Error parsing search query: 'is:\w+' is not available: every issue in Sentry Local is unresolved/,
          ),
        },
      });
    }
    expect(list({ query: "level:>=warning" })).toMatchObject({
      status: 400,
      body: { detail: expect.stringContaining("level:[warning,error,fatal]") },
    });
    expect(list({ sort: "user" })).toMatchObject({
      status: 400,
      body: { detail: expect.stringContaining("date, new, or freq") },
    });
  });

  test("finds an issue in any session, with its events and the latest", async () => {
    const { source, list } = await captured();
    const id = list({ query: "project:api" }).issues[0]?.id ?? "";
    expect(getIssue(source, { ...params, issueId: id })).toMatchObject({
      status: 200,
      body: { title: "KeyError: order 50", count: "1" },
    });

    const web = list({ query: "KeyError" }).issues[0]?.id ?? "";
    const events = (query: Parameters<typeof listIssueEvents>[1]["query"]) =>
      listIssueEvents(source, { ...params, issueId: web, query }).body as {
        title: string;
        groupID: string;
        entries?: unknown[];
      }[];
    expect(events({}).map(({ title }) => title)).toEqual([
      "KeyError: order 4",
      "KeyError: order 3",
      "KeyError: order 1",
    ]);
    expect(events({ query: "environment:dev" })).toMatchObject([
      { title: "KeyError: order 1", groupID: web },
    ]);
    expect(events({ per_page: 1 })[0]).not.toHaveProperty("entries");
    expect(events({ per_page: 1, full: true })[0]?.entries).toHaveLength(1);
    expect(
      getLatestIssueEvent(source, { org: "@local", issueId: web }),
    ).toMatchObject({ body: { title: "KeyError: order 4", groupID: web } });

    const missing = { org: "@local", issueId: "123" };
    expect(getIssue(source, { ...params, ...missing }).status).toBe(404);
    expect(getLatestIssueEvent(source, missing).status).toBe(404);
    expect(
      listIssueEvents(source, { ...params, ...missing, query: {} }).status,
    ).toBe(404);
  });

  test("match the @sentry/api response schemas, over HTTP", async () => {
    const { plane } = await captured();
    const get = async (path: string) => {
      const response = await plane.app.request(
        `http://localhost:8969/api/0/organizations/%40local/issues/${path}`,
      );
      expect(response.status, path).toBe(200);
      return (await response.json()) as unknown;
    };
    const issues = await get("?limit=100&sort=freq&project=-1");
    const [{ id } = { id: "" }] = issues as { id: string }[];
    for (const [schema, body] of [
      [vGetOrganizationIssueResponse, await get(`${id}/`)],
      [vListOrganizationIssuesResponse, issues],
      [vListOrganizationIssueEventsResponse, await get(`${id}/events/`)],
      [
        vListOrganizationIssueEventsResponse,
        await get(`${id}/events/?full=true&per_page=1`),
      ],
      [vGetOrganizationIssueEventResponse, await get(`${id}/events/latest/`)],
    ] as const) {
      expect(schemaIssues(schema, body)).toBeUndefined();
    }
    expect(await get(`${id}/events/`)).toHaveLength(3);
    expect(await get(`${id}/events/?per_page=1`)).toHaveLength(1);
  });
});

test("reads requests by the @sentry/api operation catalog", async () => {
  const { plane } = await sessionWith(logs);
  const events = "http://localhost:8969/api/0/organizations/@local/events/";
  const get = async (query: string) => {
    const response = await plane.app.request(`${events}?${query}`);
    return {
      status: response.status,
      body: (await response.json()) as unknown,
    };
  };
  const range = `start=${new Date(T0 * 1000 - 1000).toISOString()}`;
  expect(
    await get(`dataset=logs&field=message&field=severity&per_page=1&${range}`),
  ).toMatchObject({
    status: 200,
    body: { data: [{ message: "cache cold", severity: "warn" }] },
  });
  expect(await get("dataset=logs")).toEqual({
    status: 400,
    body: { detail: "Query parameter 'field' is required." },
  });
  const issue = events.replace("events/", "issues/1/events/");
  const other = await plane.app.request(`${issue}${"a".repeat(32)}/`);
  expect(await other.json()).toMatchObject({
    detail: expect.stringContaining("does not serve GET"),
  });
});

describe("web pages", () => {
  /** Follow the link that the CLI builds for something on `@local`. */
  async function visit(
    build: (org: string, source: LocalApiSource) => string,
  ): Promise<{ status: number; stream?: string; session?: string }> {
    const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
    await ingest(plane, "api", [failure, logs]);
    await ingest(plane, "web", [users]);
    const source = sessionStoreSource(plane.sessionStore);
    const response = await plane.app.request(
      withSentryBaseUrl("http://localhost:8969", () => build("@local", source)),
    );
    const location = response.headers.get("location");
    if (!location) return { status: response.status };
    const viewer = new URL(location).searchParams;
    const session = plane.sessionStore
      .list()
      .find(({ id }) => id === viewer.get("session"));
    return {
      status: response.status,
      stream: viewer.get("url") ?? "",
      session: session?.label ?? "",
    };
  }

  test("open the viewer on the session that has the item", async () => {
    const opened = { status: 302, stream: "http://localhost:8969/stream" };
    expect(
      await visit((org) =>
        buildTraceUrl(org, "cccccccc000000000000000000000002"),
      ),
    ).toEqual({
      ...opened,
      session: "web",
    });
    for (const build of [
      (org: string) => buildEventSearchUrl(org, ERROR_ID),
      (org: string, source: LocalApiSource) => {
        const { body } = listIssues(source, {
          org,
          url: "http://localhost/",
          now: NOW,
          query: { query: "project:api" },
        });
        return buildIssueUrl(org, at(body as { id: string }[], 0).id);
      },
      (org: string, source: LocalApiSource) => {
        const { body } = listTraceLogs(source, {
          org,
          url: "http://localhost/",
          now: NOW,
          query: { traceId: [TRACE_ID], query: "project:api" },
        });
        const { data } = body as unknown as { data: { id: string }[] };
        return buildLogsUrl(org, at(data, 0).id);
      },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one daemon at a time
      expect(await visit(build)).toEqual({ ...opened, session: "api" });
    }
  });

  test("are not found for an unknown item, page, or organization", async () => {
    const id = "0".repeat(32);
    for (const build of [
      (org: string) => buildTraceUrl(org, id),
      (org: string) => buildEventSearchUrl(org, id),
      (org: string) => buildLogsUrl(org, id),
      (org: string) => buildIssueUrl(org, "123"),
      (org: string) => buildLogsUrl(org),
      () => buildTraceUrl("local", TRACE_ID),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one daemon at a time
      expect(await visit(build)).toEqual({ status: 404 });
    }
  });
});

describe("getTrace", () => {
  test("joins the spans of every process into one tree", async () => {
    const { source } = await sessionWith(checkout, worker, users);
    const result = getTrace(source, {
      org: "@local",
      traceId: TRACE_ID,
      query: { additional_attributes: ["db.system"] },
    });
    expect(result.status).toBe(200);
    const [root] = result.body as unknown as {
      event_id: string;
      transaction: string;
      children: {
        event_id: string;
        op: string;
        transaction: string;
        additional_attributes?: Record<string, unknown>;
      }[];
    }[];
    expect(root).toMatchObject({
      event_id: "a000000000000001",
      event_type: "span",
      is_transaction: true,
      project_slug: "web",
      sdk_name: "sentry.javascript.node",
    });
    expect(root?.children).toMatchObject([
      {
        event_id: "a000000000000002",
        op: "db",
        transaction: "POST /checkout",
        additional_attributes: { "db.system": "postgresql" },
        is_transaction: false,
      },
      { event_id: "b000000000000001", op: "queue.task", is_transaction: true },
    ]);
  });

  test("names the session by ID once a newer one reuses its name", async () => {
    // A clock that moves on, so the second session is always the newer one.
    let now = NOW;
    const plane = createLocalControlPlane({
      controlToken: CONTROL_TOKEN,
      sessionStore: createLocalSessionStore({ now: () => now++ }),
    });
    const source = sessionStoreSource(plane.sessionStore);
    await ingest(plane, "web", [checkout]);
    const [older] = source.sessions();
    const project = () => {
      const { body } = getTrace(source, {
        org: "@local",
        traceId: TRACE_ID,
        query: {},
      });
      return (body as unknown as { project_slug: string }[])[0]?.project_slug;
    };
    expect(project()).toBe("web");

    await ingest(plane, "web", [users]);
    expect(source.find("web")?.id).not.toBe(older?.id);
    expect(project()).toBe(older?.id);
  });

  test("answers an empty list for an unknown trace", async () => {
    const { source } = await sessionWith(checkout);
    expect(
      getTrace(source, {
        org: "@local",
        traceId: "dddddddd000000000000000000000000",
        query: {},
      }),
    ).toEqual({ status: 200, body: [] });
  });
});

describe("getTraceItem and getProject", () => {
  test("returns a span's attributes and a session as a project", async () => {
    const { source } = await sessionWith(checkout);
    expect(
      getTraceItem(source, {
        org: "@local",
        itemId: "a000000000000002",
        traceId: TRACE_ID,
        itemType: "spans",
      }),
    ).toMatchObject({
      status: 200,
      body: {
        itemId: "a000000000000002",
        attributes: expect.arrayContaining([
          { name: "span.op", type: "str", value: "db" },
          { name: "db.system", type: "str", value: "postgresql" },
          { name: "region", type: "str", value: "eu" },
        ]),
      },
    });
    const project = getProject(source, { org: "@local", project: "web" });
    expect(project).toMatchObject({
      status: 200,
      body: { slug: "web", name: "web" },
    });
    expect(
      getProject(source, { org: "@local", project: "nope" }),
    ).toMatchObject({ status: 404 });
  });
});

describe("response shapes", () => {
  // vGetOrganizationTraceResponse is `array(unknown)`, so the trace route
  // relies on its GetOrganizationTraceResponse return type instead.
  test("match the @sentry/api response schemas", async () => {
    const bareId = "1".repeat(32);
    const bare = envelope("transaction", { event_id: bareId, contexts: {} });
    const { source } = await sessionWith(
      checkout,
      worker,
      users,
      failure,
      notice,
      bare,
    );
    const events = listEvents(source, {
      org: "@local",
      url: "http://localhost/",
      now: NOW,
      query: TRACE_LIST,
    });
    expect(
      schemaIssues(vListOrganizationEventsResponse, events.body),
    ).toBeUndefined();
    const item = getTraceItem(source, {
      org: "@local",
      itemId: "a000000000000002",
      traceId: TRACE_ID,
      itemType: "spans",
    });
    expect(
      schemaIssues(vRetrieveProjectTraceItemResponse, item.body),
    ).toBeUndefined();
    for (const eventId of [ERROR_ID, "f".repeat(32), bareId]) {
      const event = getProjectEvent(source, {
        org: "@local",
        project: "web",
        eventId,
      });
      expect(
        schemaIssues(vGetProjectEventResponse, event.body),
      ).toBeUndefined();
      const resolved = resolveEventId(source, { org: "@local", eventId });
      expect(
        schemaIssues(vResolveOrganizationEventIdResponse, resolved.body),
      ).toBeUndefined();
    }
  });
});

describe("HTTP", () => {
  test("serves the routes under /api/0 and refuses the rest", async () => {
    const { plane } = await sessionWith(checkout);
    const project = await plane.app.request(
      "http://localhost:8969/api/0/projects/@local/web/",
    );
    expect(project.status).toBe(200);
    // The generated client encodes the organization; a hand-written path may not.
    const encoded = await plane.app.request(
      "http://localhost:8969/api/0/projects/%40local/web/",
    );
    expect(encoded.status).toBe(200);
    const event = await plane.app.request(
      "http://localhost:8969/api/0/projects/%40local/web/events/e1/",
    );
    expect(await event.json()).toMatchObject({ title: "POST /checkout" });
    const located = await plane.app.request(
      "http://localhost:8969/api/0/organizations/%40local/eventids/e1/",
    );
    expect(await located.json()).toMatchObject({ projectSlug: "web" });
    const real = await plane.app.request(
      "http://localhost:8969/api/0/projects/local/web/",
    );
    expect(real.status).toBe(404);
    const replays = await plane.app.request(
      "http://localhost:8969/api/0/organizations/@local/replays/",
    );
    expect(replays.status).toBe(404);
    expect(((await replays.json()) as { detail: string }).detail).toContain(
      "Sentry Local does not serve GET /api/0/organizations/@local/replays/",
    );
    const foreign = await plane.app.request(
      "http://attacker.example:8969/api/0/projects/@local/web/",
    );
    expect(foreign.status).toBe(403);
  });
});

describe("plain receiver", () => {
  test("serves its buffer as project 'default' on any interface", async () => {
    const { buffer } = createLocalRetentionBuffer(50);
    const app = buildApp(buffer, { uiActions: true });
    const ingest = await app.request("http://localhost:8969/api/0/envelope/", {
      method: "POST",
      headers: { "Content-Type": "application/x-sentry-envelope" },
      body: checkout,
    });
    expect(ingest.status).toBe(200);

    const project = await app.request(
      "http://localhost:8969/api/0/projects/@local/default/",
    );
    expect(await project.json()).toMatchObject({ slug: "default" });
    const trace = await app.request(
      `http://localhost:8969/api/0/organizations/@local/trace/${TRACE_ID}/`,
    );
    expect(await trace.json()).toMatchObject([
      { event_id: "a000000000000001", project_slug: "default" },
    ]);

    const hosted = await app.request(
      "http://localhost:8969/api/0/projects/@local/default/",
      { headers: { Origin: "https://local.sentry.dev" } },
    );
    expect(hosted.status).toBe(403);

    // On loopback, reads must be addressed to loopback, like `/stream`.
    const foreign = await app.request(
      "http://localhost:8969/api/0/projects/@local/default/",
      { headers: { Host: "other.example:8969" } },
    );
    expect(foreign.status).toBe(403);

    // Bound beyond loopback (`--host 0.0.0.0`), it still serves them.
    const exposed = buildApp(buffer, { uiActions: false });
    const remote = await exposed.request(
      "http://192.168.1.5:8969/api/0/projects/@local/default/",
    );
    expect(remote.status).toBe(200);
    expect(await remote.json()).toMatchObject({ slug: "default" });
    const remoteIngest = await exposed.request(
      "http://192.168.1.5:8969/api/0/envelope/",
      {
        method: "POST",
        headers: { "Content-Type": "application/x-sentry-envelope" },
        body: users,
      },
    );
    expect(remoteIngest.status).toBe(200);
  });
});
