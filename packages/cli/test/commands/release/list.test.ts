/** `release list` search through the real command, SDK, and cursor storage. */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { listCommand } from "../../../src/commands/release/list.js";
import type { SentryContext } from "../../../src/context.js";
import { setAuthToken } from "../../../src/lib/db/auth.js";
import { setOrgRegions } from "../../../src/lib/db/regions.js";
import { ApiError } from "../../../src/lib/errors.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as resolveTarget from "../../../src/lib/resolve-target.js";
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
  period: "14d",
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
  return (await listOutput(args, flags)).stdout;
}

/** Off a terminal, hints go to stderr. */
async function listOutput(
  args: string | readonly string[],
  flags: Record<string, unknown> = {},
): Promise<{ stdout: string; stderr: string }> {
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
  return mock.output;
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

  test("leaves an environment filter in the search", async () => {
    const query = "1.2 environment:[staging,qa]";
    await list(["test-org/web", query]);

    const request = at(releaseRequests(), 0);
    expect(request.get("query")).toBe(query);
    expect(request.has("environment")).toBe(false);
  });

  test("the deprecated --environment still filters, and points to the search", async () => {
    const write = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    await list(["test-org/web", "1.2"], { environment: ["staging,qa"] });
    const stderr = write.mock.calls.map((call) => String(call[0])).join("");
    write.mockRestore();

    expect(at(releaseRequests(), 0).getAll("environment")).toEqual([
      "staging",
      "qa",
    ]);
    expect(stderr).toContain("--environment is deprecated: use a search");
    expect(stderr).toContain(
      "sentry release list my-org/ 'environment:production'",
    );
  });

  test("without a search, still defaults to production", async () => {
    const { stderr } = await listOutput("test-org/web");

    expect(at(releaseRequests(), 0).getAll("environment")).toEqual([
      "production",
    ]);
    expect(stderr).toContain(
      "Environment: production (to change it, add a search such as 'environment:staging')",
    );
  });
});

describe("release list <word>", () => {
  test("filters the detected project by environment", async () => {
    process.env["SENTRY_ORG"] = "test-org";
    process.env["SENTRY_PROJECT"] = "web";
    await list("environment:staging");

    const request = at(
      releaseRequests().filter((r) => r.get("query") !== null),
      0,
    );
    expect(request.get("query")).toBe("environment:staging");
    expect(request.has("environment")).toBe(false);
  });

  const NOTE = "Showing matching releases instead.";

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

describe("release list --period", () => {
  test("finds releases older than 90 days", async () => {
    // Sentry drops releases created before `statsPeriod`
    releasesRoute.response = (url: string) =>
      new URL(url).searchParams.has("statsPeriod")
        ? []
        : [{ version: "web@1.2.0", dateCreated: "2020-01-01T00:00:00Z" }];

    expect(await list(["test-org/", "1.2"])).toContain("web@1.2.0");
    expect(await list("test-org/web")).toContain("web@1.2.0");
  });

  test.each(["test-org/", "test-org/web", "web"])(
    "sets the period of the health data for %s",
    async (target) => {
      process.env["SENTRY_ORG"] = "test-org";
      await list(target, { period: "7d", sort: "crash_free_sessions" });

      const request = at(releaseRequests(), 0);
      expect(request.get("summaryStatsPeriod")).toBe("7d");
      expect(request.get("sort")).toBe("crash_free_sessions");
      expect(request.has("statsPeriod")).toBe(false);
    },
  );

  test("sorts the detected project by sessions in the period", async () => {
    process.env["SENTRY_ORG"] = "test-org";
    process.env["SENTRY_PROJECT"] = "web";
    const release = (
      version: string,
      totalSessions: number,
      totalSessions24h: number,
    ) => ({
      version,
      projects: [
        {
          slug: "web",
          healthData: { hasHealthData: true, totalSessions, totalSessions24h },
        },
      ],
    });
    releasesRoute.response = [
      release("web@1.0.0", 900, 1),
      release("web@2.0.0", 50, 40),
    ];
    const output = await list([], { sort: "sessions", limit: 2 });

    expect(output.indexOf("web@1.0.0")).toBeGreaterThan(-1);
    expect(output.indexOf("web@1.0.0")).toBeLessThan(
      output.indexOf("web@2.0.0"),
    );
  });

  test.each(["test-org/", "test-org/web", "web", "1.2"])(
    "says when the server can't show 90 days for %s",
    async (target) => {
      process.env["SENTRY_ORG"] = "test-org";
      process.env["SENTRY_PROJECT"] = "web";
      releasesRoute.status = 400;
      releasesRoute.response = {
        detail: "The interval should divide one day without a remainder.",
      };

      await expect(list(target, { period: "90d" })).rejects.toMatchObject({
        message: "This Sentry server can't show release health for 90 days",
        detail: "Use a shorter period, such as --period 30d",
      });
    },
  );

  test("keeps other errors for 90 days", async () => {
    releasesRoute.status = 400;
    releasesRoute.response = { detail: "Invalid release version" };

    await expect(
      list(["test-org/", "release.version:>="], { period: "90d" }),
    ).rejects.toMatchObject({ detail: "Invalid release version" });
  });

  test("accepts only the periods Sentry does", () => {
    const { parse } = (
      listCommand as unknown as {
        parameters: {
          flags: { period: { parse: (value: string) => string } };
        };
      }
    ).parameters.flags.period;

    expect(parse("48h")).toBe("48h");
    expect(() => parse("60d")).toThrow(
      "Invalid period. Must be one of: 1h, 24h, 1d, 48h, 2d, 7d, 14d, 30d, 90d",
    );
  });
});

describe.each([
  ["crash_free_sessions", "crashFreeSessions"],
  ["crash_free_users", "crashFreeUsers"],
])("release list --sort %s in detected projects", (sort, field) => {
  afterEach(() => vi.restoreAllMocks());

  /**
   * List the detected projects, each with releases given as
   * `[version, crash-free rate, day created]`, worst first as Sentry does.
   */
  async function sorted(
    projects: Record<string, [string, number | null, number][]>,
    limit: number,
  ): Promise<string[]> {
    const slugs = Object.keys(projects);
    vi.spyOn(resolveTarget, "resolveAllTargets").mockResolvedValue({
      targets: slugs.map((slug, i) => ({
        org: "test-org",
        project: slug,
        projectId: i + 1,
        orgDisplay: "test-org",
        projectDisplay: slug,
      })),
    });
    releasesRoute.response = (url: string) => {
      const id = Number(new URL(url).searchParams.get("project"));
      const slug = at(slugs, id - 1);
      return projects[slug]?.map(([version, rate, day]) => ({
        version,
        dateCreated: `2026-01-0${day}T00:00:00Z`,
        projects: [
          {
            slug,
            healthData: { hasHealthData: rate !== null, [field]: rate },
          },
        ],
      }));
    };
    const output = JSON.parse(await list([], { sort, limit, json: true }));
    return output.map((r: { version: string }) => r.version);
  }

  test("puts the worst releases of one project first", async () => {
    expect(
      await sorted(
        {
          web: [
            ["bad", 80, 1],
            ["good", 99, 2],
            ["perfect", 100, 3],
            ["no-health", null, 4],
          ],
        },
        4,
      ),
    ).toEqual(["bad", "good", "perfect", "no-health"]);
  });

  test("merges projects worst first, newest first on a tie", async () => {
    expect(
      await sorted(
        {
          web: [
            ["web-90", 90, 1],
            ["web-99", 99, 1],
            ["web-none", null, 5],
          ],
          api: [
            ["api-85", 85, 1],
            ["api-99", 99, 2],
          ],
        },
        5,
      ),
    ).toEqual(["api-85", "web-90", "api-99", "web-99", "web-none"]);
  });

  test("keeps the worst releases and one per project at the limit", async () => {
    const projects: Parameters<typeof sorted>[0] = {
      web: [
        ["web-80", 80, 1],
        ["web-90", 90, 1],
        ["web-95", 95, 1],
      ],
      api: [
        ["api-99", 99, 1],
        ["api-100", 100, 1],
      ],
    };

    expect(await sorted(projects, 3)).toEqual(["web-80", "web-90", "api-99"]);
    expect(await sorted(projects, 2)).toEqual(["web-80", "api-99"]);
    expect(await sorted(projects, 1)).toEqual(["web-80"]);
  });
});
