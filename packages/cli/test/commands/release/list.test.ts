/** `release list` search through the real command, SDK, and cursor storage. */

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { listCommand } from "../../../src/commands/release/list.js";
import type { SentryContext } from "../../../src/context.js";
import { setAuthToken } from "../../../src/lib/db/auth.js";
import { setOrgRegions } from "../../../src/lib/db/regions.js";
import { mockProcess } from "../../fixture.js";
import {
  at,
  installFetchMock,
  loadCommand,
  useEnvSandbox,
  useTestConfigDir,
} from "../../helpers.js";

useEnvSandbox([
  "SENTRY_ORG",
  "SENTRY_PROJECT",
  "SENTRY_DSN",
  "SENTRY_AUTH_TOKEN",
  "SENTRY_TOKEN",
  "SENTRY_URL",
  "SENTRY_HOST",
]);
const configDir = useTestConfigDir("release-list-", {
  isolateProjectRoot: true,
});

const DEFAULT_FLAGS = {
  limit: 1,
  sort: "date",
  period: "90d",
  status: "open",
  json: false,
  fresh: false,
} as const;

let fetchMock: ReturnType<typeof installFetchMock>;

/** The query of every request to the releases endpoint, oldest first. */
function releaseRequests(): URLSearchParams[] {
  return fetchMock.calls
    .filter((call) => call.url.includes("/releases/"))
    .map((call) => new URL(call.url).searchParams);
}

beforeEach(() => {
  fetchMock = installFetchMock([
    { match: "/environments/", response: [{ id: "1", name: "production" }] },
    {
      match: "/projects/test-org/web/",
      response: { id: "42", slug: "web", name: "web" },
    },
    {
      match: "/organizations/test-org/releases/",
      response: [{ version: "web@1.2.0", dateCreated: "2026-01-01T00:00:00Z" }],
      headers: {
        Link: '<https://us.sentry.io/api/0/>; rel="next"; results="true"; cursor="1:1:0"',
      },
    },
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

async function list(
  target: string,
  flags: Record<string, unknown> = {},
): Promise<string> {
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
  const func = await loadCommand(listCommand);
  await func.call(context, { ...DEFAULT_FLAGS, ...flags }, target);
  return mock.output.stdout;
}

describe("release list --query", () => {
  test("searches the project's releases in every environment", async () => {
    await list("test-org/web", { query: "1.2" });

    const request = at(releaseRequests(), 0);
    expect(request.get("query")).toBe("1.2");
    expect(request.getAll("project")).toEqual(["42"]);
    expect(request.has("environment")).toBe(false);
  });

  test("keeps an explicit environment", async () => {
    await list("test-org/web", { query: "1.2", environment: ["staging"] });

    expect(at(releaseRequests(), 0).getAll("environment")).toEqual(["staging"]);
  });

  test("without a search, still defaults to production", async () => {
    await list("test-org/web");

    expect(at(releaseRequests(), 0).getAll("environment")).toEqual([
      "production",
    ]);
  });
});

describe("release list pagination with filters", () => {
  test("repeats the filters in the next page hint", async () => {
    const output = await list("test-org/", {
      query: "1.2",
      sort: "users",
      environment: ["staging,qa"],
      period: "7d",
      status: "archived",
    });

    expect(output).toContain(
      `release list test-org/ -c next --query='1.2' --sort "users" -e 'staging,qa' --period 7d --status archived`,
    );
  });

  test("pages through each search with its own cursor", async () => {
    await list("test-org/", { query: "1.2" });
    await list("test-org/", { query: "1.2", cursor: "next" });

    expect(at(releaseRequests(), 1).get("cursor")).toBe("1:1:0");
    expect(at(releaseRequests(), 1).get("query")).toBe("1.2");
    await expect(
      list("test-org/", { query: "2.0", cursor: "next" }),
    ).rejects.toThrow("No next page");
  });
});
