/**
 * `createSentrySDK({ org, project })` limits commands to that project by
 * default; `limitToTarget: false` makes `org` and `project` only defaults.
 * The checks themselves are covered in `target-scope.test.ts`.
 */

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import createSentrySDK from "../../src/index.js";
import { setCachedProject } from "../../src/lib/db/project-cache.js";
import { __resetScopeLookupsForTests } from "../../src/lib/target-scope.js";
import issueFixture from "../fixtures/issue.json";
import { mockFetch, useTestConfigDir } from "../helpers.js";

/** Issue 200 is in `api`, outside the SDK's `acme/web`. */
const API_ISSUE = {
  ...issueFixture,
  id: "200",
  shortId: "API-1",
  project: { id: "2", slug: "api", name: "API", platform: "python" },
};

const PROJECTS = [
  { id: "1", slug: "web", name: "Web" },
  { id: "2", slug: "api", name: "API" },
];

/** The requests the mock API received. */
let requests: URL[] = [];

function sentryApi(): typeof fetch {
  return mockFetch(async (input, init) => {
    const url = new URL(new Request(input, init).url);
    requests.push(url);
    const path = url.pathname;
    if (path === "/api/0/organizations/") {
      return Response.json([{ id: "9", slug: "acme", name: "Acme" }]);
    }
    if (path === "/api/0/organizations/acme/") {
      return Response.json({ id: "9", slug: "acme", name: "Acme" });
    }
    if (path === "/api/0/organizations/acme/projects/") {
      return Response.json(PROJECTS);
    }
    const project = PROJECTS.find(
      ({ slug }) => path === `/api/0/projects/acme/${slug}/`,
    );
    if (project) {
      return Response.json({
        ...project,
        organization: { id: "9", slug: "acme", name: "Acme" },
      });
    }
    if (path === "/api/0/organizations/acme/issues/200/") {
      return Response.json(API_ISSUE);
    }
    if (path === "/api/0/organizations/acme/issues/") {
      return Response.json([]);
    }
    if (path === "/api/0/organizations/acme/events/") {
      return Response.json({ data: [], meta: { fields: {} } });
    }
    return Response.json({ detail: "Not found" }, { status: 404 });
  });
}

function sdkFor(options: { limitToTarget?: boolean }) {
  return createSentrySDK({
    token: `sntryu_${"a".repeat(64)}`,
    org: "acme",
    project: "web",
    ...options,
  });
}

/** An SDK limited to the `acme` organization alone. */
function orgSdk() {
  return createSentrySDK({ token: `sntryu_${"a".repeat(64)}`, org: "acme" });
}

/** The `project` filters of the list requests sent to `endpoint`. */
function projectFilters(endpoint: string): string[][] {
  return requests
    .filter(
      ({ pathname }) => pathname === `/api/0/organizations/acme/${endpoint}/`,
    )
    .map(({ searchParams }) => searchParams.getAll("project"));
}

function viewIssue(options: { limitToTarget?: boolean }): Promise<unknown> {
  return sdkFor(options).run("issue", "view", "200") as Promise<unknown>;
}

describe("createSentrySDK({ org, project })", () => {
  useTestConfigDir("sdk-limit-to-target-");
  let originalFetch: typeof fetch;

  beforeEach(() => {
    __resetScopeLookupsForTests();
    requests = [];
    originalFetch = globalThis.fetch;
    globalThis.fetch = sentryApi();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("refuses another project's issue by default", async () => {
    await expect(viewIssue({})).rejects.toThrow(
      /Issue 200 is outside this session's scope \(acme\/web\)/,
    );
  });

  test("reads it with limitToTarget: false", async () => {
    expect(await viewIssue({ limitToTarget: false })).toMatchObject({
      shortId: "API-1",
    });
  });

  // `sentry api` sends a path the caller picks; the transport refuses it
  // like any other request.
  test.each([
    "organizations/other/issues/",
    "/api/0/organizations/other/issues/",
    "projects/acme/api/",
    "issues/200/",
  ])("refuses `sentry api %s`", async (path) => {
    await expect(sdkFor({}).run("api", path)).rejects.toThrow(
      /outside this session's scope \(acme\/web\)/,
    );
  });

  // List commands look an explicit target's project up to filter by its ID.
  // The transport refuses that lookup for another project; the command must
  // not fall back to a `project:<slug>` search, which lists nothing.
  describe("list commands with a target", () => {
    const OTHER_PROJECT =
      /Project acme\/api is outside this session's scope \(acme\/web\)/;

    test.each([
      "issue list",
      "span list",
      "log list",
      "trace list",
      "alert issues list",
      "span explore",
    ])("`%s` refuses another project", async (command) => {
      const sdk = sdkFor({});
      await expect(sdk.run(...command.split(" "), "acme/api")).rejects.toThrow(
        OTHER_PROJECT,
      );
      await expect(sdk.run(...command.split(" "), "api")).rejects.toThrow(
        OTHER_PROJECT,
      );
    });

    test("refuses another project the local cache knows", async () => {
      setCachedProject("9", "2", {
        orgSlug: "acme",
        orgName: "Acme",
        projectSlug: "api",
        projectName: "API",
        projectId: "2",
      });
      await expect(sdkFor({}).run("issue", "list", "acme/api")).rejects.toThrow(
        OTHER_PROJECT,
      );
    });

    test("refuses a project in another organization", async () => {
      await expect(
        sdkFor({}).run("issue", "list", "other/api"),
      ).rejects.toThrow(
        /GET \/api\/0\/projects\/other\/api\/ is outside this session's scope \(acme\/web\)/,
      );
    });

    test.each([
      ["issue list acme/web", "issues"],
      ["issue list web", "issues"],
      ["issue list", "issues"],
      ["span list acme/web", "events"],
      ["span list", "events"],
    ])("`%s` lists the scope's project", async (command, endpoint) => {
      await sdkFor({}).run(...command.split(" "));
      expect(projectFilters(endpoint)).toEqual([["1"]]);
    });

    test("lists another project in an organization scope", async () => {
      const sdk = orgSdk();
      await sdk.run("issue", "list", "acme/api");
      await sdk.run("span", "list", "api");
      expect(projectFilters("issues")).toEqual([["2"]]);
      expect(projectFilters("events")).toEqual([["2"]]);
    });

    test("lists every project in an organization scope", async () => {
      await orgSdk().run("issue", "list", "acme/");
      expect(projectFilters("issues")).toEqual([[]]);
    });
  });
});
