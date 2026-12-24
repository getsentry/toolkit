/** `release list` search through the real command, SDK, and cursor storage. */

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { listCommand } from "../../../src/commands/release/list.js";
import type { SentryContext } from "../../../src/context.js";
import { setAuthToken } from "../../../src/lib/db/auth.js";
import { setOrgRegions } from "../../../src/lib/db/regions.js";
import { ApiError } from "../../../src/lib/errors.js";
import { mockProcess } from "../../fixture.js";
import {
  at,
  type FetchRoute,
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
let releasesRoute: FetchRoute;

/** The query of every request to the releases endpoint, oldest first. */
function releaseRequests(): URLSearchParams[] {
  return fetchMock.calls
    .filter((call) => call.url.includes("/releases/"))
    .map((call) => new URL(call.url).searchParams);
}

beforeEach(() => {
  releasesRoute = {
    match: "/organizations/test-org/releases/",
    response: [{ version: "web@1.2.0", dateCreated: "2026-01-01T00:00:00Z" }],
    headers: {
      Link: '<https://us.sentry.io/api/0/>; rel="next"; results="true"; cursor="1:1:0"',
    },
  };
  fetchMock = installFetchMock([
    {
      match: /\/organizations\/(\?|$)/,
      response: [{ id: "1", slug: "test-org", name: "Test Org" }],
    },
    { match: "/environments/", response: [{ id: "1", name: "production" }] },
    {
      match: "/projects/test-org/web/",
      response: { id: "42", slug: "web", name: "web" },
    },
    {
      match: "/projects/test-org/v2/",
      response: { id: "43", slug: "v2", name: "v2" },
    },
    {
      match: "/organizations/test-org/projects/",
      response: [
        { id: "42", slug: "web", name: "web" },
        { id: "43", slug: "v2", name: "v2" },
      ],
    },
    releasesRoute,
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
  args: string | readonly string[],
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
  await func.call(context, { ...DEFAULT_FLAGS, ...flags }, ...[args].flat());
  return mock.output.stdout;
}

describe("release list <target> <query>", () => {
  test("searches the project's releases in every environment", async () => {
    await list(["test-org/web", "1.2"]);

    const request = at(releaseRequests(), 0);
    expect(request.get("query")).toBe("1.2");
    expect(request.getAll("project")).toEqual(["42"]);
    expect(request.has("environment")).toBe(false);
  });

  test("searches the organization with release syntax", async () => {
    await list(["test-org/", "release.version:>=2.0.0"]);

    const request = at(releaseRequests(), 0);
    expect(request.get("query")).toBe("release.version:>=2.0.0");
    expect(request.has("project")).toBe(false);
  });

  test("takes a first word without a slash as the project", async () => {
    await list(["web", "1.2"]);

    const request = at(releaseRequests(), 0);
    expect(request.get("query")).toBe("1.2");
    expect(request.getAll("project")).toEqual(["42"]);
  });

  test("never searches for the first word", async () => {
    await expect(list(["1.9", "1.2"])).rejects.toThrow("not found");
    await expect(list("test-org/1.2")).rejects.toThrow(
      "To search versions: sentry release list test-org/ '1.2'",
    );

    expect(releaseRequests().filter((r) => r.get("query") !== null)).toEqual(
      [],
    );
  });

  test("keeps an explicit environment", async () => {
    await list(["test-org/web", "1.2"], { environment: ["staging"] });

    expect(at(releaseRequests(), 0).getAll("environment")).toEqual(["staging"]);
  });

  test("without a search, still defaults to production", async () => {
    await list("test-org/web");

    expect(at(releaseRequests(), 0).getAll("environment")).toEqual([
      "production",
    ]);
  });
});

describe("release list <word>", () => {
  const NOTE = "Matching releases by version instead.";

  test("lists the project with that name", async () => {
    process.env["SENTRY_ORG"] = "test-org";
    const output = await list("web");

    const request = at(releaseRequests(), 0);
    expect(request.has("query")).toBe(false);
    expect(request.getAll("project")).toEqual(["42"]);
    expect(output).not.toContain(NOTE);
  });

  // `1.2` is also similar to the project `v2`, which must not win
  test.each(["1.2", "release.version:>=2.0.0", "release:web@1 finalized:true"])(
    "searches the detected project when none is called %s",
    async (word) => {
      process.env["SENTRY_ORG"] = "test-org";
      process.env["SENTRY_PROJECT"] = "web";
      const output = await list(word);

      expect(releaseRequests()).toHaveLength(1);
      const request = at(releaseRequests(), 0);
      expect(request.get("query")).toBe(word);
      expect(request.getAll("project")).toEqual(["42"]);
      expect(request.has("environment")).toBe(false);
      expect(output).toContain(`No project '${word}'. ${NOTE}`);
    },
  );

  test("searches the detected organization without a project", async () => {
    process.env["SENTRY_ORG"] = "test-org";
    const output = await list("1.2");

    const request = at(releaseRequests(), 0);
    expect(request.get("query")).toBe("1.2");
    expect(request.has("project")).toBe(false);
    expect(output).toContain(NOTE);
    expect(output).toContain("release list test-org/ '1.2' -c next");
  });

  test("picks a similarly named project only when no version matches", async () => {
    process.env["SENTRY_ORG"] = "test-org";
    releasesRoute.response = [];
    releasesRoute.headers = {};
    const output = await list("1.2");

    const [search, listing] = releaseRequests();
    expect(search?.get("query")).toBe("1.2");
    expect(listing?.has("query")).toBe(false);
    expect(listing?.getAll("project")).toEqual(["43"]);
    expect(output).toContain("project 'v2'");
  });

  test("reports the missing project when no version matches either", async () => {
    process.env["SENTRY_ORG"] = "test-org";
    releasesRoute.response = [];
    releasesRoute.headers = {};

    await expect(list("nothing")).rejects.toThrow(
      "Project 'nothing' not found",
    );
    expect(at(releaseRequests(), 0).get("query")).toBe("nothing");
  });

  test("shows why Sentry rejects a search", async () => {
    process.env["SENTRY_ORG"] = "test-org";
    process.env["SENTRY_PROJECT"] = "web";
    releasesRoute.status = 400;
    releasesRoute.response = { detail: "Invalid release version" };

    await expect(list("release.version:>=")).rejects.toThrow(ApiError);
  });
});

describe("release list pagination with filters", () => {
  test("repeats the filters in the next page hint", async () => {
    const output = await list(["test-org/", "1.2"], {
      sort: "users",
      environment: ["staging,qa"],
      period: "7d",
      status: "archived",
    });

    expect(output).toContain(
      `release list test-org/ '1.2' --sort "users" -e 'staging,qa' --period 7d --status archived -c next`,
    );
  });

  test("pages through each search with its own cursor", async () => {
    await list(["test-org/", "1.2"]);
    await list(["test-org/", "1.2"], { cursor: "next" });

    expect(at(releaseRequests(), 1).get("cursor")).toBe("1:1:0");
    expect(at(releaseRequests(), 1).get("query")).toBe("1.2");
    await expect(
      list(["test-org/", "2.0"], { cursor: "next" }),
    ).rejects.toThrow("No next page");
  });
});
