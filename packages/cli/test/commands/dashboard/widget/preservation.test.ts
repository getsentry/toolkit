import { run } from "@stricli/core";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "vitest";
import { app } from "../../../../src/app.js";
import { buildContext } from "../../../../src/context.js";
import { setAuthToken } from "../../../../src/lib/db/auth.js";
import { resetAuthenticatedFetch } from "../../../../src/lib/sentry-client.js";
import type { DashboardDetail } from "../../../../src/types/dashboard.js";
import {
  at,
  resetHostScopingState,
  useEnvSandbox,
  useTestConfigDir,
} from "../../../helpers.js";
import { TEST_TOKEN } from "../../../mocks/routes.js";
import { createMockServer } from "../../../mocks/server.js";

const savedDashboard: DashboardDetail = {
  id: "123",
  title: "Saved transformations",
  projects: [1],
  environment: ["production"],
  period: "24h",
  widgets: [
    {
      id: "100",
      title: "Transformed spans",
      displayType: "line",
      widgetType: "spans",
      layout: { x: 0, y: 0, w: 3, h: 2 },
      queries: [
        {
          id: "200",
          name: "Primary",
          conditions: "span.op:http.client",
          columns: [],
          aggregates: ["count()", "count()", "p95(span.duration)"],
          fields: ["count()", "count()", "p95(span.duration)"],
          transformations: {
            "0": ["fill( linear )", "smooth( ema , 7 , 0.25 )"],
            "1": ["smooth(asap,7)", "fill(zero)"],
            "2": [],
          },
        },
        {
          id: "201",
          name: "Secondary",
          conditions: "span.op:db",
          columns: [],
          aggregates: ["count()"],
          fields: ["count()"],
          transformations: { "0": ["fill( linear )"] },
        },
      ],
    },
    {
      id: "101",
      title: "Other widget",
      displayType: "big_number",
      widgetType: "spans",
      layout: { x: 3, y: 0, w: 2, h: 1 },
      queries: [
        {
          id: "202",
          name: "",
          conditions: "",
          columns: [],
          aggregates: ["count()"],
          fields: ["count()"],
          transformations: { "0": ["fill(linear)"] },
        },
      ],
    },
  ],
};

const FILTER_FIELDS = [
  "projects",
  "environment",
  "period",
  "start",
  "end",
  "utc",
  "filters",
];

let stored: DashboardDetail;
let originalFetch: typeof globalThis.fetch;
const getConfigDir = useTestConfigDir("dashboard-preservation-");
useEnvSandbox([
  "SENTRY_AUTH_TOKEN",
  "SENTRY_TOKEN",
  "SENTRY_URL",
  "SENTRY_HOST",
]);
const endpoint = "/api/0/organizations/test-org/dashboards/123/";
const server = createMockServer(
  [
    {
      method: "GET",
      path: endpoint,
      response: () => ({
        body: stored,
        headers: { "Cache-Control": "no-store" },
      }),
    },
    {
      method: "PUT",
      path: endpoint,
      response: async (req: Request) => {
        const update: DashboardDetail = await req.json();
        for (const widget of update.widgets ?? []) {
          const existingWidget = stored.widgets?.find(
            (saved) => widget.id !== undefined && saved.id === widget.id,
          );
          for (const query of widget.queries ?? []) {
            if (Object.keys(query.transformations ?? {}).length > 0) {
              return {
                status: 400,
                body: {
                  detail:
                    "Transformations are not enabled for this organization.",
                },
              };
            }
            const existingQuery = existingWidget?.queries?.find(
              (saved) => query.id !== undefined && saved.id === query.id,
            );
            if (existingQuery && query.transformations === undefined) {
              query.transformations = existingQuery.transformations;
            }
          }
        }
        // Like Sentry, replace every saved filter when any of them is sent.
        const saved = { ...stored };
        if (FILTER_FIELDS.some((field) => field in update)) {
          for (const field of FILTER_FIELDS) {
            delete saved[field];
          }
        }
        stored = { ...saved, ...update };
        return { body: stored };
      },
    },
  ],
  { validTokens: [TEST_TOKEN] },
);

beforeAll(async () => {
  await server.start();
});

afterAll(() => {
  server.stop();
});

beforeEach(async () => {
  await resetHostScopingState();
  resetAuthenticatedFetch();
  stored = structuredClone(savedDashboard);
  process.env["SENTRY_URL"] = server.url;
  setAuthToken(TEST_TOKEN, undefined, undefined, { host: server.url });
  // The preload blocks network access; the mock server listens on localhost.
  originalFetch = globalThis.fetch;
  globalThis.fetch = (globalThis as { __originalFetch?: typeof fetch })
    .__originalFetch as typeof fetch;
});

afterEach(async () => {
  globalThis.fetch = originalFetch;
  resetAuthenticatedFetch();
  await resetHostScopingState();
});

/** Run the CLI in this process against the mock server. */
async function runCli(args: string[]) {
  const output = { stdout: "", stderr: "" };
  const process_ = {
    env: process.env,
    cwd: () => getConfigDir(),
    stdin: process.stdin,
    exitCode: undefined as number | undefined,
    stdout: {
      write: (chunk: string) => {
        output.stdout += chunk;
        return true;
      },
    },
    stderr: {
      write: (chunk: string) => {
        output.stderr += chunk;
        return true;
      },
    },
  };
  await run(app, args, buildContext(process_ as unknown as NodeJS.Process));
  return { ...output, exitCode: process_.exitCode ?? 0 };
}

test.each([
  ["add", ["add", "New widget", "--display", "line", "--query", "count"]],
  ["delete another widget", ["delete", "--index", "1", "--yes"]],
  ["rename", ["edit", "--index", "0", "--new-title", "Renamed"]],
  ["move", ["edit", "--index", "0", "--row", "4"]],
  ["filter", ["edit", "--index", "0", "--where", "span.op:queue"]],
])("preserves transformations after %s and reload", async (name, args) => {
  const result = await runCli([
    "dashboard",
    "widget",
    at(args, 0),
    "test-org/123",
    ...args.slice(1),
    "--json",
  ]);
  expect(result.exitCode, result.stderr).toBe(0);

  const reload = await runCli(["api", endpoint]);
  expect(reload.exitCode, reload.stderr).toBe(0);
  const expected = structuredClone(savedDashboard);
  const transformed = at(expected.widgets!, 0);
  if (name === "rename") {
    transformed.title = "Renamed";
  } else if (name === "move") {
    transformed.layout!.y = 4;
  } else if (name === "filter") {
    at(transformed.queries!, 0).conditions = "span.op:queue";
  } else if (name === "delete another widget") {
    expected.widgets!.splice(1, 1);
  }
  const reloaded: DashboardDetail = JSON.parse(reload.stdout);
  expect(reloaded).toEqual({
    ...expected,
    widgets:
      name === "add"
        ? [
            ...expected.widgets!,
            expect.objectContaining({ title: "New widget" }),
          ]
        : expected.widgets,
  });
});

test.each([
  ["add", ["New widget", "--display", "line", "--query", "count"]],
  ["edit", ["--index", "0", "--new-title", "Renamed"]],
  ["delete", ["--index", "1", "--yes"]],
])("keeps the dashboard's saved filters after %s", async (command, args) => {
  const savedFilters = {
    // -1 selects all projects
    projects: [-1],
    environment: ["production"],
    start: "2026-12-01T00:00:00Z",
    end: "2026-12-08T00:00:00Z",
    utc: true,
    filters: {
      release: ["latest"],
      globalFilter: [
        {
          dataset: "spans",
          tag: { key: "browser.name", name: "browser.name", kind: "tag" },
          value: "browser.name:[Chrome]",
        },
      ],
    },
  };
  const { title, widgets } = savedDashboard;
  stored = structuredClone({ id: "123", title, widgets, ...savedFilters });

  const result = await runCli([
    "dashboard",
    "widget",
    command,
    "test-org/123",
    ...args,
  ]);

  expect(result.exitCode, result.stderr).toBe(0);
  expect(stored.widgets).not.toEqual(widgets);
  expect(stored).toMatchObject(savedFilters);
});

test("describes saved transformations after an edit", async () => {
  const result = await runCli([
    "dashboard",
    "widget",
    "edit",
    "test-org/123",
    "--index",
    "0",
    "--new-title",
    "Renamed",
  ]);
  expect(result.exitCode, result.stderr).toBe(0);

  const lines = result.stdout
    .split("\n")
    .filter((line) => line.includes("Query"))
    .map((line) => line.trim());
  expect(lines).toEqual([
    "• Query 1 · count() (aggregate 1): fill( linear ) → smooth( ema , 7 , 0.25 ) · smooth(fill(count()#1,linear),ema,7,0.25)",
    "• Query 1 · count() (aggregate 2): smooth(asap,7) → fill(zero) · fill(smooth(count()#2,asap,7),zero)",
    "• Query 1 · p95(span.duration) (aggregate 3): none",
    "• Query 2 · count() (aggregate 1): fill( linear )",
  ]);
});

test("reports unavailable transformation settings after an edit", async () => {
  for (const query of at(stored.widgets!, 0).queries!) {
    delete query.transformations;
  }

  const result = await runCli([
    "dashboard",
    "widget",
    "edit",
    "test-org/123",
    "--index",
    "0",
    "--new-title",
    "Renamed",
  ]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(
    result.stdout
      .split("\n")
      .filter((line) => line.includes("Query"))
      .map((line) => line.trim()),
  ).toEqual([
    "• Query 1 · unavailable (this Sentry server does not report transformations)",
    "• Query 2 · unavailable (this Sentry server does not report transformations)",
  ]);
});

test("reports the saved widget transformations in edit JSON", async () => {
  const result = await runCli([
    "dashboard",
    "widget",
    "edit",
    "test-org/123",
    "--index",
    "0",
    "--new-title",
    "Renamed",
    "--json",
  ]);
  expect(result.exitCode, result.stderr).toBe(0);

  const { widget } = JSON.parse(result.stdout);
  expect(
    widget.queries.map(
      (query: { transformations?: unknown }) => query.transformations,
    ),
  ).toEqual(
    at(savedDashboard.widgets!, 0).queries!.map(
      (query) => query.transformations,
    ),
  );
});
