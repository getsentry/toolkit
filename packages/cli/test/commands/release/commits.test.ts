import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commitsCommand } from "../../../src/commands/release/commits.js";
import type { SentryContext } from "../../../src/context.js";
import { setAuthToken } from "../../../src/lib/db/auth.js";
import { setOrgRegions } from "../../../src/lib/db/regions.js";
import { mockProcess } from "../../fixture.js";
import {
  at,
  type FetchRoute,
  installFetchMock,
  loadCommand,
  useTestConfigDir,
} from "../../helpers.js";

const configDir = useTestConfigDir("release-commits-", {
  isolateProjectRoot: true,
});

const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9001122334";

function commit(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    message: "fix: Keep the cart after login\n\nFixes SHOP-1",
    dateCreated: "2026-01-01T00:00:00Z",
    author: { name: "Jane Doe", email: "jane@example.com" },
    repository: { id: "1", name: "test-org/web" },
    pullRequest: null,
    releases: [],
    ...overrides,
  };
}

let fetchMock: ReturnType<typeof installFetchMock>;
let commitsRoute: FetchRoute;

beforeEach(() => {
  commitsRoute = {
    match: "/organizations/test-org/releases/web%401.0.0/commits/",
    response: [commit(SHA)],
  };
  fetchMock = installFetchMock([commitsRoute]);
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

function requests(): URLSearchParams[] {
  return fetchMock.calls.map((call) => new URL(call.url).searchParams);
}

async function commits(flags: Record<string, unknown> = {}) {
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
  const func = await loadCommand(commitsCommand);
  await func.call(
    context,
    { limit: 25, json: false, ...flags },
    "test-org/web@1.0.0",
  );
  return mock.output;
}

describe("release commits", () => {
  test("lists commits with one request", async () => {
    const { stdout } = await commits();

    expect(requests()).toHaveLength(1);
    expect(at(requests(), 0).get("per_page")).toBe("25");
    expect(stdout).toContain("a1b2c3d4e5f6");
    expect(stdout).not.toContain(SHA);
    expect(stdout).toContain("Keep the cart");
    expect(stdout).not.toContain("SHOP-1");
    expect(stdout).toContain("Jane Doe");
    expect(stdout).toContain("test-org/web");
  });

  test("lists a commit without a message, author, or repository", async () => {
    // Sentry sends empty objects for a missing author and repository
    commitsRoute.response = [
      commit("abc", { message: null, author: {}, repository: {} }),
    ];

    expect((await commits()).stdout).toContain("abc");
  });

  test("keeps the whole commit in JSON", async () => {
    const { stdout } = await commits({ json: true });

    expect(JSON.parse(stdout)).toEqual({
      data: [commit(SHA)],
      hasMore: false,
      hasPrev: false,
    });
  });

  test("pages through the commits", async () => {
    commitsRoute.headers = {
      Link: '<https://us.sentry.io/api/0/>; rel="next"; results="true"; cursor="1:1:0"',
    };

    const first = await commits({ limit: 1 });
    expect(first.stderr).toContain(
      "sentry release commits test-org/web@1.0.0 -c next",
    );

    await commits({ limit: 1, cursor: "next" });
    expect(at(requests(), 1).get("cursor")).toBe("1:1:0");
  });

  test("says when the release has no commits", async () => {
    commitsRoute.response = [];

    const { stdout, stderr } = await commits();
    expect(stdout).toContain("No commits found for this release.");
    expect(stderr).not.toContain("Showing");
  });

  test("fails for a release that doesn't exist", async () => {
    commitsRoute.status = 404;
    commitsRoute.response = { detail: "The requested resource does not exist" };

    await expect(commits()).rejects.toThrow(
      "Failed to list commits for release 'web@1.0.0'",
    );
  });
});
