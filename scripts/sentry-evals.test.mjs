import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { casesFromReport, reportEvals } from "./sentry-evals.mjs";

const FILE = "/repo/packages/mcp-server-evals/src/evals/get-issue.eval.ts";
const NAME = "src/evals/get-issue.eval.ts";

function assertion(overrides) {
  return {
    ancestorTitles: ["get-issue"],
    fullName: "get-issue Explain CLOUDFLARE-MCP-41",
    title: "Explain CLOUDFLARE-MCP-41",
    status: "passed",
    duration: 1500,
    failureMessages: [],
    meta: {
      eval: {
        scores: [
          {
            name: "ToolCallScorer",
            score: 1,
            metadata: { rationale: "Called get_issue_details", matched: 1 },
          },
        ],
        avgScore: 1,
        output: "The issue is a TypeError.",
        toolCalls: [
          {
            name: "get_issue_details",
            arguments: { issueId: "CLOUDFLARE-MCP-41" },
            status: "ok",
          },
        ],
        thresholdFailed: false,
      },
    },
    ...overrides,
  };
}

function report(assertionResults, file = {}) {
  return {
    startTime: Date.UTC(2026, 11, 7),
    testResults: [{ name: FILE, status: "passed", assertionResults, ...file }],
  };
}

test("maps a scored case", () => {
  assert.deepEqual(casesFromReport(report([assertion()])), [
    {
      name: `${NAME} > get-issue Explain CLOUDFLARE-MCP-41`,
      status: "passed",
      input: "Explain CLOUDFLARE-MCP-41",
      output: {
        result: "The issue is a TypeError.",
        tool_calls: [
          {
            name: "get_issue_details",
            arguments: { issueId: "CLOUDFLARE-MCP-41" },
            status: "ok",
          },
        ],
      },
      error: null,
      scores: [
        {
          name: "ToolCallScorer",
          score: 1,
          explanation: "Called get_issue_details",
          metadata: { matched: 1 },
        },
      ],
      attributes: { file: NAME, suite: "get-issue" },
      duration_seconds: 1.5,
    },
  ]);
});

test("keeps a case below its threshold as failed", () => {
  const [result] = casesFromReport(
    report(
      [
        assertion({
          status: "failed",
          failureMessages: ["Score: 0.20 below threshold: 0.60"],
        }),
      ],
      { status: "failed" },
    ),
  );
  assert.equal(result.status, "failed");
  assert.equal(result.error, "Score: 0.20 below threshold: 0.60");
});

test("reports a case that failed before scoring as an error", () => {
  const [result] = casesFromReport(
    report(
      [
        assertion({
          status: "failed",
          meta: {},
          failureMessages: ["AI_APICallError: Missing Authentication header"],
        }),
      ],
      {
        status: "failed",
      },
    ),
  );
  assert.equal(result.status, "error");
  assert.equal(result.output, null);
  assert.deepEqual(result.scores, []);
});

test("leaves out skipped cases and reports a file that failed to load", () => {
  const cases = casesFromReport(
    report([assertion({ status: "skipped" })], {
      status: "failed",
      message: "Cannot find module './utils'",
    }),
  );
  assert.deepEqual(cases, [
    {
      name: `${NAME} > [file error]`,
      status: "error",
      input: null,
      error: "Cannot find module './utils'",
      attributes: { file: NAME },
    },
  ]);
});

test("rejects a report from outside the evals package", () => {
  assert.throws(
    () =>
      casesFromReport({
        testResults: [
          {
            name: "/repo/other.eval.ts",
            status: "passed",
            assertionResults: [],
          },
        ],
      }),
    /inside packages\/mcp-server-evals/,
  );
});

let dir;
let requests;

function mockFetch(t, respond) {
  requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push({ url, authorization: init.headers.Authorization, body });
    return respond(url, body);
  });
}

function writeReport(value) {
  const file = join(dir, "eval-results.json");
  writeFileSync(file, JSON.stringify(value));
  return file;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sentry-evals-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("skips the upload without an API key", async (t) => {
  mockFetch(t, () => assert.fail("fetch should not run"));
  assert.equal(
    await reportEvals(writeReport(report([assertion()])), {}),
    undefined,
  );
  assert.deepEqual(requests, []);
});

test("registers the run, then uploads each case", async (t) => {
  const event = join(dir, "event.json");
  writeFileSync(
    event,
    JSON.stringify({
      pull_request: {
        number: 42,
        html_url: "https://github.com/getsentry/toolkit/pull/42",
        head: { sha: "head-sha", ref: "feat/x" },
        base: { sha: "base-sha" },
        user: { login: "octocat" },
      },
    }),
  );
  mockFetch(t, (url, body) =>
    Response.json(
      url.endsWith("/api/runs")
        ? { id: "run-1" }
        : { id: body.run_id, reported: 1, total: 1 },
    ),
  );
  const second = assertion({
    fullName: "get-issue Explain the event",
    title: "Explain the event",
  });

  const url = await reportEvals(writeReport(report([assertion(), second])), {
    SENTRY_EVALS_API_KEY: "key ",
    GITHUB_ACTIONS: "true",
    GITHUB_EVENT_NAME: "pull_request",
    GITHUB_EVENT_PATH: event,
    GITHUB_REPOSITORY: "getsentry/toolkit",
    GITHUB_SHA: "merge-sha",
    GITHUB_RUN_ID: "7",
    GITHUB_ACTOR: "octocat",
  });

  assert.equal(url, "https://evals.sentry.dev/run/run-1");
  assert.deepEqual(
    requests.map(({ url }) => url),
    [
      "https://evals.sentry.dev/api/runs",
      "https://evals.sentry.dev/api/runs/run-1/cases",
      "https://evals.sentry.dev/api/runs/run-1/cases",
    ],
  );
  assert.ok(
    requests.every(({ authorization }) => authorization === "Bearer key"),
  );
  const run = requests[0].body;
  assert.equal(run.dataset, "sentry-mcp");
  assert.equal(run.created_at, "2026-12-07T00:00:00.000Z");
  assert.deepEqual(run.scenarios, [
    { name: `${NAME} > get-issue Explain CLOUDFLARE-MCP-41` },
    { name: `${NAME} > get-issue Explain the event` },
  ]);
  assert.deepEqual(run.source, {
    trigger: "pull_request",
    actor: "octocat",
    branch: "feat/x",
    sha: "head-sha",
    base_sha: "base-sha",
    pr_number: 42,
    pr_url: "https://github.com/getsentry/toolkit/pull/42",
    pr_author: "octocat",
    commit_url: "https://github.com/getsentry/toolkit/commit/head-sha",
    run_url: "https://github.com/getsentry/toolkit/actions/runs/7/attempts/1",
  });
  assert.deepEqual(
    requests
      .slice(1)
      .map(({ body }) => [body.run_id, body.scenarios.map(({ name }) => name)]),
    [
      ["run-1", [`${NAME} > get-issue Explain CLOUDFLARE-MCP-41`]],
      ["run-1", [`${NAME} > get-issue Explain the event`]],
    ],
  );
});

test("refuses duplicate case names before creating a run", async (t) => {
  mockFetch(t, () => assert.fail("fetch should not run"));
  await assert.rejects(
    reportEvals(writeReport(report([assertion(), assertion()])), {
      SENTRY_EVALS_API_KEY: "key",
    }),
    /Duplicate case names/,
  );
});

test("fails without printing the response body", async (t) => {
  mockFetch(t, () => new Response("secret echo", { status: 401 }));
  await assert.rejects(
    reportEvals(writeReport(report([assertion()])), {
      SENTRY_EVALS_API_KEY: "key",
    }),
    (error) =>
      error.message === "Sentry Evals POST /api/runs failed (HTTP 401)",
  );
});

test("fails when a case is not accepted", async (t) => {
  mockFetch(t, (url) =>
    Response.json(
      url.endsWith("/api/runs")
        ? { id: "run-1" }
        : { id: "run-1", reported: 0, total: 1 },
    ),
  );
  await assert.rejects(
    reportEvals(writeReport(report([assertion()])), {
      SENTRY_EVALS_API_KEY: "key",
    }),
    /did not accept case/,
  );
});
