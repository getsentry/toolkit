/**
 * Issue stats command integration tests.
 *
 * Exercise routing, issue resolution, the HTTP client, and output together.
 * Only the external HTTP boundary is mocked.
 */

import { run } from "@stricli/core";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { app } from "../../../src/app.js";
import type { SentryContext } from "../../../src/context.js";
import type { EventsTimeSeriesResponse } from "../../../src/lib/api/explore.js";
import { setAuthToken } from "../../../src/lib/db/auth.js";
import { setOrgRegion } from "../../../src/lib/db/regions.js";
import { mockFetch, useEnvSandbox, useTestConfigDir } from "../../helpers.js";

const getConfigDir = useTestConfigDir("issue-stats-", {
  isolateProjectRoot: true,
});
useEnvSandbox(["SENTRY_AUTH_TOKEN", "SENTRY_TOKEN", "SENTRY_PLAIN_OUTPUT"]);

const REGION_URL = "https://de.sentry.io";
const ISSUE_PATH = "/api/0/organizations/test-org/issues/12345/";
const TIMESERIES_PATH = "/api/0/organizations/test-org/events-timeseries/";
const ERROR_ISSUE = {
  id: "12345",
  shortId: "FRONT-ABC",
  title: "Example application error",
  issueCategory: "error",
  type: "error",
  project: { id: "42", slug: "frontend", name: "Frontend" },
};

/** Synthetic two-bucket response for the events and users series. */
function series(yAxis: string, values: number[]) {
  return {
    yAxis,
    meta: { valueType: "integer", valueUnit: null, interval: 14_400_000 },
    values: values.map((value, index) => ({
      timestamp: Date.UTC(2026, 0, 1) + index * 14_400_000,
      value,
      incomplete: false,
    })),
  };
}

const TIMESERIES: EventsTimeSeriesResponse = {
  meta: {
    dataset: "errors",
    start: Date.UTC(2026, 0, 1),
    end: Date.UTC(2026, 0, 1, 8),
  },
  timeSeries: [
    series("count()", [12, 30]),
    series("count_unique(user)", [3, 7]),
  ],
};

let originalFetch: typeof globalThis.fetch;
let requests: Request[];
let issue: Record<string, unknown>;

beforeEach(() => {
  originalFetch = globalThis.fetch;
  requests = [];
  issue = ERROR_ISSUE;
  setAuthToken("test-token");
  setOrgRegion("test-org", REGION_URL);
  globalThis.fetch = mockFetch(async (input, init) => {
    const request = new Request(input, init);
    requests.push(request);
    const { pathname } = new URL(request.url);
    if (pathname === ISSUE_PATH) {
      return Response.json(issue);
    }
    if (pathname === TIMESERIES_PATH) {
      return Response.json(TIMESERIES);
    }
    throw new Error(`Unexpected request: ${request.url}`);
  });
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

async function runCli(args: string[]) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const writer = (sink: string[], isTTY: boolean) => ({
    write(value: string | Uint8Array) {
      sink.push(String(value));
      return true;
    },
    isTTY,
  });
  const stdoutWriter = writer(stdout, true);
  const stderrWriter = writer(stderr, false);
  const context: SentryContext = {
    process: {
      ...process,
      stdout: stdoutWriter,
      stderr: stderrWriter,
      exitCode: undefined,
    } as unknown as typeof process,
    env: process.env,
    cwd: getConfigDir(),
    homeDir: getConfigDir(),
    configDir: getConfigDir(),
    stdin: process.stdin,
    stdout: stdoutWriter,
    stderr: stderrWriter,
  };
  await run(app, args, context);
  return {
    stdout: stdout.join(""),
    stderr: stderr.join(""),
    exitCode: context.process.exitCode ?? 0,
  };
}

function timeseriesRequest(): URL {
  const request = requests.find(
    (r) => new URL(r.url).pathname === TIMESERIES_PATH,
  );
  return new URL(request?.url ?? "");
}

describe("sentry issue stats", () => {
  test("queries the issue's events and users in its project over 14 days", async () => {
    const result = await runCli(["issue", "stats", "test-org/12345", "--json"]);

    expect(result.exitCode).toBe(0);
    const params = timeseriesRequest().searchParams;
    expect(params.getAll("yAxis")).toEqual(["count()", "count_unique(user)"]);
    expect(params.get("dataset")).toBe("errors");
    expect(params.get("query")).toBe("issue.id:12345");
    expect(params.getAll("project")).toEqual(["42"]);
    expect(params.get("statsPeriod")).toBe("14d");
    expect(params.get("interval")).toBe("4h");

    expect(JSON.parse(result.stdout)).toEqual({
      ...TIMESERIES,
      dataset: "errors",
      query: "issue.id:12345",
      issueId: "12345",
      shortId: "FRONT-ABC",
      title: "Example application error",
      url: expect.stringContaining("/issues/12345/"),
    });
  });

  test("passes an absolute --period through as start and end", async () => {
    const result = await runCli([
      "issue",
      "stats",
      "test-org/12345",
      "--period",
      "2026-01-01..2026-01-02",
      "--json",
    ]);

    expect(result.exitCode).toBe(0);
    const params = timeseriesRequest().searchParams;
    expect(params.get("statsPeriod")).toBeNull();
    expect(params.get("start")).toMatch(/^2026-01-01/);
    expect(params.get("end")).toMatch(/^2026-01-02/);
  });

  test("selects top-level fields with --fields", async () => {
    const result = await runCli([
      "issue",
      "stats",
      "test-org/12345",
      "--json",
      "--fields",
      "shortId,timeSeries",
    ]);

    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      shortId: "FRONT-ABC",
      timeSeries: TIMESERIES.timeSeries,
    });
  });

  test("shows both series under the issue in human output", async () => {
    process.env["SENTRY_PLAIN_OUTPUT"] = "1";
    const result = await runCli(["issue", "stats", "test-org/12345"]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("FRONT-ABC: Example application error");
    expect(result.stdout).toContain("count()");
    expect(result.stdout).toContain("count_unique(user)");
    expect(result.stdout).toContain("30");
    expect(result.stdout).toContain("7");
  });

  test("refuses a non-error issue instead of charting zeros", async () => {
    issue = {
      ...ERROR_ISSUE,
      issueCategory: "performance",
      type: "performance_n_plus_one_db_queries",
    };
    const result = await runCli(["issue", "stats", "test-org/12345"]);

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("performance issue");
    expect(
      requests.some((r) => new URL(r.url).pathname === TIMESERIES_PATH),
    ).toBe(false);
  });
});
