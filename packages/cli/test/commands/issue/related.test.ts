import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { relatedCommand } from "../../../src/commands/issue/related.js";
import type { SentryContext } from "../../../src/context.js";
import { setAuthToken } from "../../../src/lib/db/auth.js";
import { setOrgRegions } from "../../../src/lib/db/regions.js";
import { mockProcess } from "../../fixture.js";
import {
  type FetchRoute,
  installFetchMock,
  loadCommand,
  useTestConfigDir,
} from "../../helpers.js";

const configDir = useTestConfigDir("issue-related-", {
  isolateProjectRoot: true,
});

const ISSUE = {
  id: "100",
  shortId: "WEB-1",
  title: "TypeError: boom",
  status: "unresolved",
  permalink: "https://test-org.sentry.io/issues/100/",
};
const DUPLICATE = {
  id: "101",
  shortId: "WEB-2",
  title: "TypeError: a | b",
  status: "resolved",
  lastSeen: "2026-01-01T00:00:00Z",
  permalink: "https://test-org.sentry.io/issues/101/",
};
const NOT_METRIC = {
  type: "contributing",
  status: "not_applicable",
  detail: "Only metric issues have contributing issues.",
};

let fetchMock: ReturnType<typeof installFetchMock>;
let relatedRoute: FetchRoute;

beforeEach(() => {
  relatedRoute = {
    match: "/organizations/test-org/issues/100/related/",
    response: {
      data: [
        {
          issue: DUPLICATE,
          relations: [
            { type: "similar_stacktrace", score: 0.93 },
            { type: "same_title" },
          ],
        },
      ],
      investigations: [],
      meta: {
        types: [{ type: "similar_stacktrace", status: "ok" }, NOT_METRIC],
      },
    },
  };
  fetchMock = installFetchMock([
    relatedRoute,
    { match: "/organizations/test-org/issues/100/", response: ISSUE },
  ]);
  setAuthToken("test-token");
  setOrgRegions([
    {
      slug: "test-org",
      regionUrl: "https://us.sentry.io",
      orgId: "1",
      orgName: "Test Org",
    },
  ]);
});

afterEach(() => fetchMock.restore());

function relatedQueries(): URLSearchParams[] {
  return fetchMock.calls
    .map((call) => new URL(call.url))
    .filter((url) => url.pathname.endsWith("/related/"))
    .map((url) => url.searchParams);
}

async function related(flags: Record<string, unknown> = {}) {
  const mock = mockProcess();
  const context: SentryContext = {
    configDir: configDir(),
    cwd: configDir(),
    env: process.env,
    homeDir: configDir(),
    process,
    stdin: process.stdin,
    stdout: mock.process.stdout,
    stderr: mock.process.stderr,
  };
  const func = await loadCommand(relatedCommand);
  await func.call(
    context,
    { limit: 10, json: false, ...flags },
    "test-org/100",
  );
  return mock.output;
}

describe("issue related", () => {
  test("shows how each issue is related", async () => {
    const { stdout } = await related();

    expect(stdout).toContain("WEB-2");
    expect(stdout).toMatch(/similar stack trace\s.*\(93%\), same title/s);
    expect(stdout).toContain("Resolved");
    expect(stdout).not.toContain("Not checked");
  });

  test("asks for every type that finds issues in one request", async () => {
    await related();

    expect(relatedQueries()).toHaveLength(1);
    expect(relatedQueries()[0]?.getAll("type")).toEqual([
      "similar_stacktrace",
      "same_trace",
      "contributing",
      "same_title",
      "same_supergroup",
    ]);
    expect(relatedQueries()[0]?.get("limit")).toBe("10");
  });

  test("asks only for the types passed with --type", async () => {
    await related({ type: ["same_trace"], limit: 3 });

    expect(relatedQueries()[0]?.getAll("type")).toEqual(["same_trace"]);
    expect(relatedQueries()[0]?.get("limit")).toBe("3");
  });

  test("outputs the issues with their relations as JSON", async () => {
    const { stdout } = await related({ json: true });

    expect(JSON.parse(stdout)).toEqual({
      org: "test-org",
      issueId: "100",
      shortId: "WEB-1",
      permalink: ISSUE.permalink,
      relatedIssues: [
        {
          ...DUPLICATE,
          relations: [
            { type: "similar_stacktrace", score: 0.93 },
            { type: "same_title" },
          ],
        },
      ],
      relationTypes: [{ type: "similar_stacktrace", status: "ok" }, NOT_METRIC],
    });
  });

  test("says which types failed next to the issues that were found", async () => {
    relatedRoute.response = {
      data: [{ issue: DUPLICATE, relations: [{ type: "same_title" }] }],
      meta: {
        types: [
          { type: "same_title", status: "ok" },
          {
            type: "same_trace",
            status: "unavailable",
            detail: "Trace search is temporarily unavailable.",
          },
        ],
      },
    };

    const { stdout } = await related();
    expect(stdout).toContain("WEB-2");
    expect(stdout).toContain(
      "Not checked: same trace. Trace search is temporarily unavailable.",
    );
  });

  test("explains an empty result", async () => {
    relatedRoute.response = { data: [], meta: { types: [NOT_METRIC] } };

    const { stdout } = await related();
    expect(stdout).toContain("No related issues found for WEB-1.");
    expect(stdout).toContain(
      "Not checked: contributing. Only metric issues have contributing issues.",
    );
  });
});
