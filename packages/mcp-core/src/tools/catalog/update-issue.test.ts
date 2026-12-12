import {
  issueFixture,
  mswServer,
  relatedIssuesFixture,
} from "@sentry/mcp-server-mocks";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiValidationError } from "@sentry/api/client";
import { UserInputError } from "../../errors";
import { logIssue } from "../../telem/logging";
import { prepareToolParams } from "../catalog-runtime/availability.js";
import {
  assertStructuredOnlyResult,
  getStructuredContent,
} from "../../test-utils/structured-content.js";
import updateIssue, { updateIssueOutputSchema } from "./update-issue.js";

vi.mock("../../telem/logging", () => ({
  logIssue: vi.fn(),
  logWarn: vi.fn(),
}));

/**
 * The issue fixture. Tests swap `assignedTo` for any shape the API accepts or
 * returns, including request-body echoes.
 */
type MockIssue = Omit<typeof issueFixture, "assignedTo"> & {
  assignedTo: unknown;
};

function structured(result: unknown) {
  assertStructuredOnlyResult(result);
  return updateIssueOutputSchema.parse(getStructuredContent(result));
}

const serverContext = {
  constraints: {},
  accessToken: "access-token",
  userId: "1",
};

function createIssue(overrides: Partial<MockIssue> = {}): MockIssue {
  return {
    ...structuredClone(issueFixture),
    ...overrides,
  };
}

afterEach(() => {
  mswServer.resetHandlers();
  vi.clearAllMocks();
});

describe("update_issue", () => {
  it("updates issue status", async () => {
    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: "resolved",
        assignedTo: undefined,
        issueUrl: undefined,
        regionUrl: null,
      },
      serverContext,
    );
    expect(structured(result)).toMatchInlineSnapshot(`
      {
        "changes": {
          "assignedTo": null,
          "ignoreBehavior": null,
          "priority": null,
          "status": {
            "from": "unresolved",
            "to": "resolved",
          },
        },
        "current": {
          "assignedTo": "Jane Developer",
          "ignoreBehavior": null,
          "priority": "medium",
          "status": "resolved",
        },
        "effect": "The issue is now marked as resolved and will no longer generate alerts",
        "issueId": "CLOUDFLARE-MCP-41",
        "issueUrl": "https://sentry-mcp-evals.sentry.io/issues/CLOUDFLARE-MCP-41",
        "organizationSlug": "sentry-mcp-evals",
        "reasonComment": null,
        "sideQuests": [
          {
            "details": [
              "\`WEB-1A2\` (same trace): \`TypeError: Failed to fetch\`",
            ],
            "id": "related_issues_open",
            "next": [
              {
                "args": {
                  "organizationSlug": "sentry-mcp-evals",
                  "resourceId": "WEB-1A2",
                  "resourceType": "issue",
                },
                "tool": "get_sentry_resource",
              },
            ],
            "tip": "1 issue related to this one is still open. Check whether this change covers it too.",
          },
        ],
        "title": "Error: Tool list_organizations is already registered",
        "updated": true,
      }
    `);
  });

  it("does not leak raw issue fields into structured content", async () => {
    const leakyIssue = {
      ...createIssue({ status: "resolved" }),
      culprit: "must-not-leak-culprit",
      metadata: { value: "must-not-leak-metadata" },
    };
    mswServer.use(
      http.put(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => HttpResponse.json(leakyIssue),
        { once: true },
      ),
    );

    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: "resolved",
        assignedTo: undefined,
        issueUrl: undefined,
        regionUrl: null,
      },
      serverContext,
    );

    assertStructuredOnlyResult(result);
    // Serialize the raw result: parsing with the output schema would strip
    // unknown keys and hide a leak.
    const serialized = JSON.stringify(result);
    expect(serialized).toContain("CLOUDFLARE-MCP-41");
    expect(serialized).not.toContain("must-not-leak");
  });

  it("reports updated=false when the PUT returns the issue unchanged", async () => {
    const unchangedIssue = createIssue();
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => HttpResponse.json(unchangedIssue),
      ),
      http.put(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => HttpResponse.json(unchangedIssue),
      ),
    );

    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: "resolved",
        assignedTo: undefined,
        issueUrl: undefined,
        regionUrl: null,
      },
      serverContext,
    );

    const output = structured(result);
    expect(output.updated).toBe(false);
    expect(output.changes).toEqual({
      status: null,
      ignoreBehavior: null,
      assignedTo: null,
      priority: null,
    });
    expect(output.current.status).toBe("unresolved");
    expect(output.effect).toBeNull();
  });

  it("updates issue assignment", async () => {
    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: undefined,
        assignedTo: "john.doe",
        issueUrl: undefined,
        regionUrl: null,
      },
      serverContext,
    );
    expect(structured(result)).toMatchInlineSnapshot(`
      {
        "changes": {
          "assignedTo": {
            "from": "Jane Developer",
            "to": "john.doe",
          },
          "ignoreBehavior": null,
          "priority": null,
          "status": null,
        },
        "current": {
          "assignedTo": "john.doe",
          "ignoreBehavior": null,
          "priority": "medium",
          "status": "unresolved",
        },
        "effect": null,
        "issueId": "CLOUDFLARE-MCP-41",
        "issueUrl": "https://sentry-mcp-evals.sentry.io/issues/CLOUDFLARE-MCP-41",
        "organizationSlug": "sentry-mcp-evals",
        "reasonComment": null,
        "title": "Error: Tool list_organizations is already registered",
        "updated": true,
      }
    `);
  });

  it("reports a reassignment between users with the same name", async () => {
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () =>
          HttpResponse.json(
            createIssue({ assignedTo: { type: "user", id: "7", name: "Me" } }),
          ),
      ),
      http.put(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () =>
          HttpResponse.json(
            createIssue({ assignedTo: { type: "user", id: "8", name: "Me" } }),
          ),
      ),
    );

    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: undefined,
        assignedTo: "user:8",
        issueUrl: undefined,
        regionUrl: null,
      },
      serverContext,
    );

    const output = structured(result);
    expect(output.updated).toBe(true);
    expect(output.changes.assignedTo).toEqual({ from: "Me", to: "Me" });
  });

  it("unassigns an issue", async () => {
    let requestBody: Record<string, unknown> | undefined;
    const currentIssue = createIssue();
    const updatedIssue = createIssue({ assignedTo: null });

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => HttpResponse.json(currentIssue),
      ),
      http.put(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        async ({ request }) => {
          requestBody = (await request.json()) as Record<string, unknown>;
          return HttpResponse.json(updatedIssue);
        },
      ),
    );

    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: undefined,
        assignedTo: null,
        issueUrl: undefined,
        regionUrl: null,
      },
      serverContext,
    );

    expect(requestBody).toEqual({ assignedTo: "" });
    const output = structured(result);
    expect(output.changes.assignedTo).toEqual({
      from: "Jane Developer",
      to: "Unassigned",
    });
    expect(output.current.assignedTo).toBe("Unassigned");
  });

  it("skips status updates when the requested status is already set", async () => {
    let putCalled = false;
    const currentIssue = createIssue({
      status: "resolved",
      statusDetails: {},
    });

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => HttpResponse.json(currentIssue),
      ),
      http.put(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => {
          putCalled = true;
          return HttpResponse.json(currentIssue);
        },
      ),
    );

    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: "resolved",
        assignedTo: undefined,
        issueUrl: undefined,
        regionUrl: null,
      },
      serverContext,
    );

    expect(putCalled).toBe(false);
    const output = structured(result);
    expect(output.updated).toBe(false);
    expect(output.current.status).toBe("resolved");
  });

  it("skips assignment updates when the requested assignee is already set", async () => {
    let putCalled = false;
    const currentIssue = createIssue();

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => HttpResponse.json(currentIssue),
      ),
      http.put(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => {
          putCalled = true;
          return HttpResponse.json(currentIssue);
        },
      ),
    );

    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: undefined,
        assignedTo: "user:12345",
        issueUrl: undefined,
        regionUrl: null,
      },
      serverContext,
    );

    expect(putCalled).toBe(false);
    const output = structured(result);
    expect(output.updated).toBe(false);
    expect(output.changes).toEqual({
      status: null,
      ignoreBehavior: null,
      assignedTo: null,
      priority: null,
    });
  });

  it("updates issue priority without changing status or assignment", async () => {
    let putBody: unknown;
    mswServer.use(
      http.put(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        async ({ request }) => {
          putBody = await request.json();
          return HttpResponse.json(createIssue({ priority: "low" }));
        },
        { once: true },
      ),
    );

    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        priority: "low",
        issueUrl: undefined,
        regionUrl: null,
      },
      serverContext,
    );

    expect(putBody).toEqual({ priority: "low" });
    const output = structured(result);
    expect(output.updated).toBe(true);
    expect(output.changes).toEqual({
      status: null,
      ignoreBehavior: null,
      assignedTo: null,
      priority: { from: "medium", to: "low" },
    });
    expect(output.current.status).toBe("unresolved");
    expect(output.current.priority).toBe("low");
    expect(output.effect).toBeNull();
  });

  it("skips priority updates when the requested priority is already set", async () => {
    let putCalled = false;
    const currentIssue = createIssue({ priority: "high" });

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => HttpResponse.json(currentIssue),
      ),
      http.put(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => {
          putCalled = true;
          return HttpResponse.json(currentIssue);
        },
      ),
    );

    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        priority: "high",
        issueUrl: undefined,
        regionUrl: null,
      },
      serverContext,
    );

    expect(putCalled).toBe(false);
    const output = structured(result);
    expect(output.updated).toBe(false);
    expect(output.changes.priority).toBeNull();
    expect(output.current.priority).toBe("high");
  });

  it("updates both status and assignment", async () => {
    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: "resolved",
        assignedTo: "me",
        issueUrl: undefined,
        regionUrl: null,
      },
      serverContext,
    );
    expect(structured(result)).toMatchInlineSnapshot(`
      {
        "changes": {
          "assignedTo": {
            "from": "Jane Developer",
            "to": "You",
          },
          "ignoreBehavior": null,
          "priority": null,
          "status": {
            "from": "unresolved",
            "to": "resolved",
          },
        },
        "current": {
          "assignedTo": "me",
          "ignoreBehavior": null,
          "priority": "medium",
          "status": "resolved",
        },
        "effect": "The issue is now marked as resolved and will no longer generate alerts",
        "issueId": "CLOUDFLARE-MCP-41",
        "issueUrl": "https://sentry-mcp-evals.sentry.io/issues/CLOUDFLARE-MCP-41",
        "organizationSlug": "sentry-mcp-evals",
        "reasonComment": null,
        "sideQuests": [
          {
            "details": [
              "\`WEB-1A2\` (same trace): \`TypeError: Failed to fetch\`",
            ],
            "id": "related_issues_open",
            "next": [
              {
                "args": {
                  "organizationSlug": "sentry-mcp-evals",
                  "resourceId": "WEB-1A2",
                  "resourceType": "issue",
                },
                "tool": "get_sentry_resource",
              },
            ],
            "tip": "1 issue related to this one is still open. Check whether this change covers it too.",
          },
        ],
        "title": "Error: Tool list_organizations is already registered",
        "updated": true,
      }
    `);
  });

  it("updates issue as resolved in next release", async () => {
    const currentIssue = createIssue({
      status: "unresolved",
      statusDetails: {},
    });
    const updatedIssue = createIssue({
      status: "resolved",
      statusDetails: {
        inNextRelease: true,
      },
    });

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => HttpResponse.json(currentIssue),
      ),
      http.put(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => HttpResponse.json(updatedIssue),
      ),
    );

    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: "resolvedInNextRelease",
        assignedTo: undefined,
        issueUrl: undefined,
        regionUrl: null,
      },
      serverContext,
    );

    const output = structured(result);
    expect(output.changes.status).toEqual({
      from: "unresolved",
      to: "resolvedInNextRelease",
    });
    expect(output.current.status).toBe("resolvedInNextRelease");
    expect(output.effect).toBe(
      "The issue is now marked as resolved in the upcoming release",
    );
  });

  it("explains a next-release resolution that Sentry stores in a release", async () => {
    // Sentry stores resolvedInNextRelease as resolved in a release when it can
    // already pick one, e.g. the issue's latest release in a semver project.
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () =>
          HttpResponse.json(
            createIssue({ status: "unresolved", statusDetails: {} }),
          ),
      ),
      http.put(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () =>
          HttpResponse.json(
            createIssue({
              status: "resolved",
              statusDetails: { inRelease: "my-app@1.2.3" },
            }),
          ),
      ),
    );

    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: "resolvedInNextRelease",
        assignedTo: undefined,
        issueUrl: undefined,
        regionUrl: null,
      },
      serverContext,
    );

    const output = structured(result);
    expect(output.current.status).toBe("resolvedInRelease");
    expect(output.effect).toBe(
      "The issue is now resolved in the next release. Sentry stored this as resolved in release my-app@1.2.3: with semantic versioning that is the latest release seen for this issue, otherwise the release after it. Events from releases newer than the issue's latest release will reopen it as a regression",
    );
  });

  it("skips updates when the issue is already resolved in next release", async () => {
    let putCalled = false;
    const currentIssue = createIssue({
      status: "resolved",
      statusDetails: {
        inNextRelease: true,
      },
    });

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => HttpResponse.json(currentIssue),
      ),
      http.put(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => {
          putCalled = true;
          return HttpResponse.json(currentIssue);
        },
      ),
    );

    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: "resolvedInNextRelease",
        assignedTo: undefined,
        issueUrl: undefined,
        regionUrl: null,
      },
      serverContext,
    );

    expect(putCalled).toBe(false);
    const output = structured(result);
    expect(output.updated).toBe(false);
    expect(output.current.status).toBe("resolvedInNextRelease");
  });

  it("resolves an issue in a specific release", async () => {
    let putBody: unknown;
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => HttpResponse.json(createIssue({ status: "unresolved" })),
      ),
      http.put(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        async ({ request }) => {
          putBody = await request.json();
          return HttpResponse.json(
            createIssue({
              status: "resolved",
              statusDetails: { inRelease: "backend@1.4.2" },
            }),
          );
        },
      ),
    );

    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: "resolved",
        inRelease: "backend@1.4.2",
        assignedTo: undefined,
        issueUrl: undefined,
        regionUrl: null,
      },
      serverContext,
    );

    expect(putBody).toEqual({
      status: "resolved",
      statusDetails: { inRelease: "backend@1.4.2" },
    });
    expect(structured(result)).toMatchInlineSnapshot(`
      {
        "changes": {
          "assignedTo": null,
          "ignoreBehavior": null,
          "priority": null,
          "status": {
            "from": "unresolved",
            "to": "resolvedInRelease",
          },
        },
        "current": {
          "assignedTo": "Jane Developer",
          "ignoreBehavior": null,
          "priority": "medium",
          "status": "resolvedInRelease",
        },
        "effect": "The issue is now marked as resolved in release backend@1.4.2. Events from newer releases will reopen it as a regression",
        "issueId": "CLOUDFLARE-MCP-41",
        "issueUrl": "https://sentry-mcp-evals.sentry.io/issues/CLOUDFLARE-MCP-41",
        "organizationSlug": "sentry-mcp-evals",
        "reasonComment": null,
        "sideQuests": [
          {
            "details": [
              "\`WEB-1A2\` (same trace): \`TypeError: Failed to fetch\`",
            ],
            "id": "related_issues_open",
            "next": [
              {
                "args": {
                  "organizationSlug": "sentry-mcp-evals",
                  "resourceId": "WEB-1A2",
                  "resourceType": "issue",
                },
                "tool": "get_sentry_resource",
              },
            ],
            "tip": "1 issue related to this one is still open. Check whether this change covers it too.",
          },
        ],
        "title": "Error: Tool list_organizations is already registered",
        "updated": true,
      }
    `);
  });

  it("resolves an issue in a commit", async () => {
    let putBody: unknown;
    const sha = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => HttpResponse.json(createIssue({ status: "unresolved" })),
      ),
      http.put(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        async ({ request }) => {
          putBody = await request.json();
          return HttpResponse.json(
            createIssue({
              status: "resolved",
              statusDetails: {
                inCommit: { id: sha, repository: { name: "my-org/backend" } },
              },
            }),
          );
        },
      ),
    );

    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: "resolved",
        inCommit: sha,
        inCommitRepository: "my-org/backend",
        assignedTo: undefined,
        issueUrl: undefined,
        regionUrl: null,
      },
      serverContext,
    );

    expect(putBody).toEqual({
      status: "resolved",
      statusDetails: {
        inCommit: { commit: sha, repository: "my-org/backend" },
      },
    });
    const output = structured(result);
    expect(output.changes.status).toEqual({
      from: "unresolved",
      to: "resolvedInCommit",
    });
    expect(output.effect).toBe(
      `The issue is now marked as resolved in commit ${sha}. It will be resolved in the first release that contains this commit`,
    );
  });

  it.each([
    {
      name: "skips a commit resolution that Sentry reports as its release",
      activityCommit: "A1B2C3D4E5F6A1B2C3D4E5F6A1B2C3D4E5F6A1B2",
      rejects: false,
    },
    {
      name: "rejects a different commit on an issue resolved in a release",
      activityCommit: "ffffffffffffffffffffffffffffffffffffffff",
      rejects: true,
    },
  ])("$name", async ({ activityCommit, rejects }) => {
    let putCalled = false;
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () =>
          HttpResponse.json(
            createIssue({
              status: "resolved",
              statusDetails: { inRelease: "backend@1.4.2" },
            }),
          ),
      ),
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/activities/",
        () =>
          HttpResponse.json({
            activity: [
              { id: "3", type: "note", data: { text: "shipped" } },
              {
                id: "2",
                type: "set_resolved_in_commit",
                data: { commit: { id: activityCommit } },
              },
              { id: "1", type: "set_resolved", data: {} },
            ],
          }),
      ),
      http.put(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => {
          putCalled = true;
          return HttpResponse.json(createIssue());
        },
      ),
    );

    const run = updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: "resolved",
        inCommit: "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
        inCommitRepository: "my-org/backend",
        assignedTo: undefined,
        issueUrl: undefined,
        regionUrl: null,
      },
      serverContext,
    );

    if (rejects) {
      await expect(run).rejects.toThrow(
        "The issue is already resolved (`resolvedInRelease`)",
      );
    } else {
      const output = structured(await run);
      expect(output.updated).toBe(false);
      expect(output.current.status).toBe("resolvedInRelease");
    }
    expect(putCalled).toBe(false);
  });

  it("skips updates when the issue is already resolved in the requested release", async () => {
    let putCalled = false;
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () =>
          HttpResponse.json(
            createIssue({
              status: "resolved",
              statusDetails: { inRelease: "backend@1.4.2" },
            }),
          ),
      ),
      http.put(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => {
          putCalled = true;
          return HttpResponse.json(createIssue());
        },
      ),
    );

    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: "resolved",
        inRelease: "backend@1.4.2",
        assignedTo: undefined,
        issueUrl: undefined,
        regionUrl: null,
      },
      serverContext,
    );

    expect(putCalled).toBe(false);
    const output = structured(result);
    expect(output.updated).toBe(false);
    expect(output.current.status).toBe("resolvedInRelease");
  });

  it.each([
    { current: "resolved", statusDetails: {} },
    {
      current: "resolvedInNextRelease",
      statusDetails: { inNextRelease: true },
    },
    {
      current: "resolvedInRelease",
      statusDetails: { inRelease: "backend@1.4.1" },
    },
  ])(
    "rejects a release resolution for an issue that is already $current",
    async ({ current, statusDetails }) => {
      let putCalled = false;
      mswServer.use(
        http.get(
          "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
          () =>
            HttpResponse.json(
              createIssue({ status: "resolved", statusDetails }),
            ),
        ),
        http.put(
          "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
          () => {
            putCalled = true;
            return HttpResponse.json(createIssue());
          },
        ),
      );

      await expect(
        updateIssue.handler(
          {
            organizationSlug: "sentry-mcp-evals",
            issueId: "CLOUDFLARE-MCP-41",
            status: "resolved",
            inRelease: "backend@1.4.2",
            assignedTo: undefined,
            issueUrl: undefined,
            regionUrl: null,
          },
          serverContext,
        ),
      ).rejects.toThrow(
        `The issue is already resolved (\`${current}\`). To resolve it in a different release or commit, first set \`status\` to \`unresolved\`, then resolve it again.`,
      );
      expect(putCalled).toBe(false);
    },
  );

  it("skips a plain resolve when the issue is already resolved in a release", async () => {
    let putCalled = false;
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () =>
          HttpResponse.json(
            createIssue({
              status: "resolved",
              statusDetails: { inRelease: "backend@1.4.2" },
            }),
          ),
      ),
      http.put(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => {
          putCalled = true;
          return HttpResponse.json(createIssue());
        },
      ),
    );

    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: "resolved",
        assignedTo: undefined,
        issueUrl: undefined,
        regionUrl: null,
      },
      serverContext,
    );

    expect(putCalled).toBe(false);
    expect(structured(result).updated).toBe(false);
  });

  it("explains that inRelease needs the full release version", async () => {
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => HttpResponse.json(createIssue({ status: "unresolved" })),
      ),
      http.put(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () =>
          HttpResponse.json(
            {
              statusDetails: {
                inRelease: ["Unable to find a release with the given version."],
              },
            },
            { status: 400 },
          ),
      ),
    );

    const error = await updateIssue
      .handler(
        {
          organizationSlug: "sentry-mcp-evals",
          issueId: "CLOUDFLARE-MCP-41",
          status: "resolved",
          inRelease: "1.4.2",
          assignedTo: undefined,
          issueUrl: undefined,
          regionUrl: null,
        },
        serverContext,
      )
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(UserInputError);
    expect((error as Error).message).toMatchInlineSnapshot(
      `"Sentry rejected \`inRelease\` \`1.4.2\`: Unable to find a release with the given version. \`inRelease\` must match a release of this issue's project exactly as Sentry stores it, often with a package prefix and build suffix (e.g. \`my-app@1.2.3+45\`). Copy the version from find_releases. The issue was not changed."`,
    );
  });

  it("keeps other validation errors from the resolve request", async () => {
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => HttpResponse.json(createIssue({ status: "unresolved" })),
      ),
      http.put(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () =>
          HttpResponse.json(
            { assignedTo: ["Unknown actor input"] },
            { status: 400 },
          ),
      ),
    );

    const error = await updateIssue
      .handler(
        {
          organizationSlug: "sentry-mcp-evals",
          issueId: "CLOUDFLARE-MCP-41",
          status: "resolved",
          inRelease: "backend@1.4.2",
          assignedTo: undefined,
          issueUrl: undefined,
          regionUrl: null,
        },
        serverContext,
      )
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiValidationError);
  });

  it.each([
    {
      name: "inRelease with resolvedInNextRelease",
      params: { status: "resolvedInNextRelease" as const, inRelease: "1.0.0" },
      error:
        "`resolvedInNextRelease` picks the release itself, so it takes no `inRelease` or `inCommit`",
    },
    {
      name: "inRelease without resolved status",
      params: { status: "unresolved" as const, inRelease: "1.0.0" },
      error:
        "`inRelease` and `inCommit` can only be used when `status` is `resolved`",
    },
    {
      name: "both inRelease and inCommit",
      params: {
        status: "resolved" as const,
        inRelease: "1.0.0",
        inCommit: "abc",
        inCommitRepository: "my-org/backend",
      },
      error: "Choose only one of `inRelease` or `inCommit`",
    },
    {
      name: "inCommit without inCommitRepository",
      params: { status: "resolved" as const, inCommit: "abc" },
      error: "`inCommit` requires `inCommitRepository`",
    },
    {
      name: "inCommitRepository without inCommit",
      params: {
        status: "resolved" as const,
        inCommitRepository: "my-org/backend",
      },
      error: "`inCommitRepository` requires `inCommit`",
    },
  ])("rejects $name", async ({ params, error }) => {
    await expect(
      updateIssue.handler(
        {
          organizationSlug: "sentry-mcp-evals",
          issueId: "CLOUDFLARE-MCP-41",
          assignedTo: undefined,
          issueUrl: undefined,
          regionUrl: null,
          ...params,
        },
        serverContext,
      ),
    ).rejects.toThrow(error);
  });

  it("assigns issue to team by slug", async () => {
    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: undefined,
        assignedTo: "team:the-goats",
        issueUrl: undefined,
        regionUrl: null,
      },
      serverContext,
    );
    expect(structured(result).changes.assignedTo?.to).toBe("team:the-goats");
  });

  it("ignores issue until it escalates by default", async () => {
    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: "ignored",
        assignedTo: undefined,
        issueUrl: undefined,
        regionUrl: null,
      },
      serverContext,
    );
    expect(structured(result)).toMatchInlineSnapshot(`
      {
        "changes": {
          "assignedTo": null,
          "ignoreBehavior": {
            "from": null,
            "to": "Until escalating",
          },
          "priority": null,
          "status": {
            "from": "unresolved",
            "to": "ignored",
          },
        },
        "current": {
          "assignedTo": "Jane Developer",
          "ignoreBehavior": "Until escalating",
          "priority": "medium",
          "status": "ignored",
        },
        "effect": "The issue is now ignored until it escalates",
        "issueId": "CLOUDFLARE-MCP-41",
        "issueUrl": "https://sentry-mcp-evals.sentry.io/issues/CLOUDFLARE-MCP-41",
        "organizationSlug": "sentry-mcp-evals",
        "reasonComment": null,
        "sideQuests": [
          {
            "details": [
              "\`WEB-1A2\` (same trace): \`TypeError: Failed to fetch\`",
            ],
            "id": "related_issues_open",
            "next": [
              {
                "args": {
                  "organizationSlug": "sentry-mcp-evals",
                  "resourceId": "WEB-1A2",
                  "resourceType": "issue",
                },
                "tool": "get_sentry_resource",
              },
            ],
            "tip": "1 issue related to this one is still open. Check whether this change covers it too.",
          },
        ],
        "title": "Error: Tool list_organizations is already registered",
        "updated": true,
      }
    `);
  });

  it("ignores issue forever when requested", async () => {
    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: "ignored",
        ignoreMode: "forever",
        assignedTo: undefined,
        issueUrl: undefined,
        regionUrl: null,
      },
      serverContext,
    );
    const output = structured(result);
    expect(output.current.ignoreBehavior).toBe("Forever");
    expect(output.effect).toBe("The issue is now ignored indefinitely");
  });

  it("ignores issue until it occurs a set number of times", async () => {
    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: "ignored",
        ignoreMode: "untilOccurrenceCount",
        ignoreCount: 100,
        ignoreWindowMinutes: 60,
        assignedTo: undefined,
        issueUrl: undefined,
        regionUrl: null,
      },
      serverContext,
    );
    expect(structured(result)).toMatchInlineSnapshot(`
      {
        "changes": {
          "assignedTo": null,
          "ignoreBehavior": {
            "from": null,
            "to": "Until it occurs 100 times in 60 minutes",
          },
          "priority": null,
          "status": {
            "from": "unresolved",
            "to": "ignored",
          },
        },
        "current": {
          "assignedTo": "Jane Developer",
          "ignoreBehavior": "Until it occurs 100 times in 60 minutes",
          "priority": "medium",
          "status": "ignored",
        },
        "effect": "The issue is now ignored until it occurs 100 times in 60 minutes",
        "issueId": "CLOUDFLARE-MCP-41",
        "issueUrl": "https://sentry-mcp-evals.sentry.io/issues/CLOUDFLARE-MCP-41",
        "organizationSlug": "sentry-mcp-evals",
        "reasonComment": null,
        "sideQuests": [
          {
            "details": [
              "\`WEB-1A2\` (same trace): \`TypeError: Failed to fetch\`",
            ],
            "id": "related_issues_open",
            "next": [
              {
                "args": {
                  "organizationSlug": "sentry-mcp-evals",
                  "resourceId": "WEB-1A2",
                  "resourceType": "issue",
                },
                "tool": "get_sentry_resource",
              },
            ],
            "tip": "1 issue related to this one is still open. Check whether this change covers it too.",
          },
        ],
        "title": "Error: Tool list_organizations is already registered",
        "updated": true,
      }
    `);
  });

  it("preserves existing ignore behavior when assigning an already ignored issue", async () => {
    let lastRequestBody: Record<string, unknown> | undefined;
    let currentIssue = createIssue({
      status: "ignored",
      substatus: "archived_until_condition_met",
      statusDetails: {
        ignoreCount: 3,
        ignoreWindow: 60,
      },
    });

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => HttpResponse.json(currentIssue),
      ),
      http.put(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        async ({ request }) => {
          lastRequestBody = (await request.json()) as Record<string, unknown>;
          currentIssue = {
            ...currentIssue,
            assignedTo:
              lastRequestBody["assignedTo"] ?? currentIssue.assignedTo,
          };
          return HttpResponse.json(currentIssue);
        },
      ),
    );

    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: "ignored",
        assignedTo: "john.doe",
        issueUrl: undefined,
        regionUrl: null,
      },
      serverContext,
    );

    expect(lastRequestBody).toEqual({
      assignedTo: "john.doe",
    });
    const output = structured(result);
    expect(output.current.ignoreBehavior).toBe(
      "Until it occurs 3 times in 60 minutes",
    );
    expect(output.changes.ignoreBehavior).toBeNull();
    expect(output.effect).toBeNull();
  });

  it("updates condition-based ignore behavior for already ignored issues", async () => {
    let lastRequestBody: Record<string, unknown> | undefined;
    let currentIssue = createIssue({
      status: "ignored",
      substatus: "archived_until_condition_met",
      statusDetails: {
        ignoreCount: 3,
        ignoreWindow: 60,
      },
    });

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => HttpResponse.json(currentIssue),
      ),
      http.put(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        async ({ request }) => {
          lastRequestBody = (await request.json()) as Record<string, unknown>;
          currentIssue = {
            ...currentIssue,
            status: "ignored",
            statusDetails: {
              ignoreCount: lastRequestBody["ignoreCount"],
              ignoreWindow: lastRequestBody["ignoreWindow"],
            },
          };
          return HttpResponse.json(currentIssue);
        },
      ),
    );

    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: "ignored",
        ignoreMode: "untilOccurrenceCount",
        ignoreCount: 10,
        ignoreWindowMinutes: 30,
        assignedTo: undefined,
        issueUrl: undefined,
        regionUrl: null,
      },
      serverContext,
    );

    expect(lastRequestBody).toEqual({
      status: "ignored",
      substatus: "archived_until_condition_met",
      ignoreCount: 10,
      ignoreWindow: 30,
    });
    const output = structured(result);
    expect(output.changes.ignoreBehavior).toEqual({
      from: "Until it occurs 3 times in 60 minutes",
      to: "Until it occurs 10 times in 30 minutes",
    });
    expect(output.current.ignoreBehavior).toBe(
      "Until it occurs 10 times in 30 minutes",
    );
  });

  it("returns no changes when the ignore behavior already matches", async () => {
    let putCalled = false;
    const currentIssue = createIssue({
      status: "ignored",
      substatus: "archived_until_condition_met",
      statusDetails: {
        ignoreCount: 3,
      },
    });

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => HttpResponse.json(currentIssue),
      ),
      http.put(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => {
          putCalled = true;
          return HttpResponse.json(currentIssue);
        },
      ),
    );

    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: "ignored",
        ignoreMode: "untilOccurrenceCount",
        ignoreCount: 3,
        assignedTo: undefined,
        issueUrl: undefined,
        regionUrl: null,
      },
      serverContext,
    );

    expect(putCalled).toBe(false);
    const output = structured(result);
    expect(output.updated).toBe(false);
    expect(output.current.ignoreBehavior).toBe("Until it occurs 3 more times");
  });

  it("rejects cross-family ignore changes for already ignored issues", async () => {
    let putCalled = false;
    const currentIssue = createIssue({
      status: "ignored",
      substatus: "archived_forever",
      statusDetails: {},
    });

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => HttpResponse.json(currentIssue),
      ),
      http.put(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => {
          putCalled = true;
          return HttpResponse.json(currentIssue);
        },
      ),
    );

    await expect(
      updateIssue.handler(
        {
          organizationSlug: "sentry-mcp-evals",
          issueId: "CLOUDFLARE-MCP-41",
          status: "ignored",
          ignoreMode: "untilOccurrenceCount",
          ignoreCount: 10,
          assignedTo: undefined,
          issueUrl: undefined,
          regionUrl: null,
        },
        serverContext,
      ),
    ).rejects.toThrow(
      "Changing ignore behavior on an already ignored issue between `untilEscalating`, `forever`, and condition-based modes is not supported.",
    );
    expect(putCalled).toBe(false);
  });

  it("returns no changes when the issue is already ignored as requested", async () => {
    let putCalled = false;
    const currentIssue = createIssue({
      status: "ignored",
      substatus: "archived_forever",
      statusDetails: {},
    });

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => HttpResponse.json(currentIssue),
      ),
      http.put(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => {
          putCalled = true;
          return HttpResponse.json(currentIssue);
        },
      ),
    );

    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: "ignored",
        ignoreMode: "forever",
        assignedTo: undefined,
        issueUrl: undefined,
        regionUrl: null,
      },
      serverContext,
    );

    expect(putCalled).toBe(false);
    const output = structured(result);
    expect(output.updated).toBe(false);
    expect(output.current.ignoreBehavior).toBe("Forever");
  });

  it("treats archived_forever as authoritative over stale ignore details", async () => {
    let putCalled = false;
    const currentIssue = createIssue({
      status: "ignored",
      substatus: "archived_forever",
      statusDetails: {
        ignoreCount: 3,
      },
    });

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => HttpResponse.json(currentIssue),
      ),
      http.put(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => {
          putCalled = true;
          return HttpResponse.json(currentIssue);
        },
      ),
    );

    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: "ignored",
        ignoreMode: "forever",
        assignedTo: undefined,
        issueUrl: undefined,
        regionUrl: null,
      },
      serverContext,
    );

    expect(putCalled).toBe(false);
    const output = structured(result);
    expect(output.updated).toBe(false);
    expect(output.current.ignoreBehavior).toBe("Forever");
  });

  it("validates required parameters", async () => {
    await expect(
      updateIssue.handler(
        {
          organizationSlug: undefined,
          issueId: undefined,
          status: undefined,
          assignedTo: undefined,
          issueUrl: undefined,
          regionUrl: null,
        },
        serverContext,
      ),
    ).rejects.toThrow("Either `issueId` or `issueUrl` must be provided");
  });

  it("validates organization slug when using issueId", async () => {
    await expect(
      updateIssue.handler(
        {
          organizationSlug: undefined,
          issueId: "CLOUDFLARE-MCP-41",
          status: "resolved",
          assignedTo: undefined,
          issueUrl: undefined,
          regionUrl: null,
        },
        serverContext,
      ),
    ).rejects.toThrow(
      "`organizationSlug` is required when providing `issueId`",
    );
  });

  it("rejects issues outside the active project constraint", async () => {
    await expect(
      updateIssue.handler(
        {
          organizationSlug: "sentry-mcp-evals",
          issueId: "CLOUDFLARE-MCP-41",
          status: "resolved",
          assignedTo: undefined,
          issueUrl: undefined,
          regionUrl: null,
        },
        {
          ...serverContext,
          constraints: {
            ...serverContext.constraints,
            projectSlug: "frontend",
          },
        },
      ),
    ).rejects.toThrow(
      'Issue is outside the active project constraint. Expected project "frontend".',
    );
  });

  it("validates update parameters", async () => {
    await expect(
      updateIssue.handler(
        {
          organizationSlug: "sentry-mcp-evals",
          issueId: "CLOUDFLARE-MCP-41",
          status: undefined,
          assignedTo: undefined,
          issueUrl: undefined,
          regionUrl: null,
        },
        serverContext,
      ),
    ).rejects.toThrow(
      "At least one of `status`, `assignedTo`, or `priority` must be provided to update the issue",
    );
  });

  it("validates ignore options require ignored status", async () => {
    await expect(
      updateIssue.handler(
        {
          organizationSlug: "sentry-mcp-evals",
          issueId: "CLOUDFLARE-MCP-41",
          status: "resolved",
          ignoreMode: "forever",
          assignedTo: undefined,
          issueUrl: undefined,
          regionUrl: null,
        },
        serverContext,
      ),
    ).rejects.toThrow(
      "Ignore options can only be used when `status` is `ignored`",
    );
  });

  it("validates ignore windows require a matching count", async () => {
    await expect(
      updateIssue.handler(
        {
          organizationSlug: "sentry-mcp-evals",
          issueId: "CLOUDFLARE-MCP-41",
          status: "ignored",
          ignoreWindowMinutes: 60,
          assignedTo: undefined,
          issueUrl: undefined,
          regionUrl: null,
        },
        serverContext,
      ),
    ).rejects.toThrow("`ignoreWindowMinutes` requires `ignoreCount`");
  });

  it("posts reason as a comment when updating issue status", async () => {
    let commentPosted: { text: string } | undefined;
    const currentIssue = createIssue({
      status: "unresolved",
      statusDetails: {},
    });
    const updatedIssue = createIssue({
      status: "resolved",
      statusDetails: {},
    });

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => HttpResponse.json(currentIssue),
      ),
      http.put(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => HttpResponse.json(updatedIssue),
      ),
      http.post(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/notes/",
        async ({ request }) => {
          commentPosted = (await request.json()) as { text: string };
          return HttpResponse.json({
            id: "12345",
            text: commentPosted.text,
            type: "note",
            dateCreated: new Date().toISOString(),
          });
        },
      ),
    );

    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: "resolved",
        assignedTo: undefined,
        issueUrl: undefined,
        regionUrl: null,
        reason: "Resolved because the root cause was fixed in PR #123",
      },
      serverContext,
    );

    expect(commentPosted).toEqual({
      text: "Resolved because the root cause was fixed in PR #123",
    });
    expect(structured(result).reasonComment).toEqual({
      status: "posted",
      text: "Resolved because the root cause was fixed in PR #123",
      error: null,
    });
  });

  it("does not post a comment when reason is not provided", async () => {
    let commentPosted = false;
    const currentIssue = createIssue({
      status: "unresolved",
      statusDetails: {},
    });
    const updatedIssue = createIssue({
      status: "resolved",
      statusDetails: {},
    });

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => HttpResponse.json(currentIssue),
      ),
      http.put(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => HttpResponse.json(updatedIssue),
      ),
      http.post(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/notes/",
        () => {
          commentPosted = true;
          return HttpResponse.json({});
        },
      ),
    );

    await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: "resolved",
        assignedTo: undefined,
        issueUrl: undefined,
        regionUrl: null,
      },
      serverContext,
    );

    expect(commentPosted).toBe(false);
  });

  it("posts reason as a comment even when no state changes are needed", async () => {
    let commentPosted: { text: string } | undefined;
    const currentIssue = createIssue({
      status: "resolved",
      statusDetails: {},
    });

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => HttpResponse.json(currentIssue),
      ),
      http.post(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/notes/",
        async ({ request }) => {
          commentPosted = (await request.json()) as { text: string };
          return HttpResponse.json({
            id: "12345",
            text: commentPosted.text,
            type: "note",
            dateCreated: new Date().toISOString(),
          });
        },
      ),
    );

    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: "resolved",
        assignedTo: undefined,
        issueUrl: undefined,
        regionUrl: null,
        reason: "Confirmed this is no longer an issue after deploy",
      },
      serverContext,
    );

    expect(commentPosted).toEqual({
      text: "Confirmed this is no longer an issue after deploy",
    });
    const output = structured(result);
    expect(output.updated).toBe(false);
    expect(output.reasonComment).toEqual({
      status: "posted",
      text: "Confirmed this is no longer an issue after deploy",
      error: null,
    });
  });

  it("does not throw when comment posting fails after a successful update", async () => {
    const currentIssue = createIssue({
      status: "unresolved",
      statusDetails: {},
    });
    const updatedIssue = createIssue({
      status: "resolved",
      statusDetails: {},
    });

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => HttpResponse.json(currentIssue),
      ),
      http.put(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => HttpResponse.json(updatedIssue),
      ),
      http.post(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/notes/",
        () => HttpResponse.json({ detail: "Rate limited" }, { status: 429 }),
      ),
    );

    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: "resolved",
        assignedTo: undefined,
        issueUrl: undefined,
        regionUrl: null,
        reason: "Resolving because fix deployed",
      },
      serverContext,
    );

    // Update succeeded — output should show it
    const output = structured(result);
    expect(output.changes.status).toEqual({
      from: "unresolved",
      to: "resolved",
    });
    // Comment failure should be reported gracefully, not thrown
    expect(output.reasonComment?.status).toBe("not_posted");
    expect(output.reasonComment?.error).toEqual(expect.any(String));
  });

  it("does not call logIssue when comment posting fails with a 403 permission error", async () => {
    const currentIssue = createIssue({
      status: "unresolved",
      statusDetails: {},
    });
    const updatedIssue = createIssue({
      status: "resolved",
      statusDetails: {},
    });

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => HttpResponse.json(currentIssue),
      ),
      http.put(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => HttpResponse.json(updatedIssue),
      ),
      http.post(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/notes/",
        () =>
          HttpResponse.json(
            { detail: "You do not have permission to perform this action." },
            { status: 403 },
          ),
      ),
    );

    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: "resolved",
        assignedTo: undefined,
        issueUrl: undefined,
        regionUrl: null,
        reason: "Resolving because fix deployed",
      },
      serverContext,
    );

    // Update succeeded — output should show it
    const output = structured(result);
    expect(output.changes.status).toEqual({
      from: "unresolved",
      to: "resolved",
    });
    // Comment failure should be reported gracefully, not thrown
    expect(output.reasonComment?.status).toBe("not_posted");
    expect(output.reasonComment?.error).toEqual(expect.any(String));
    // Expected 403 permission errors must NOT be logged as Sentry issues
    expect(logIssue).not.toHaveBeenCalled();
  });

  it("treats a duplicate comment as already present on the no-changes path", async () => {
    const currentIssue = createIssue({
      status: "resolved",
      statusDetails: {},
    });

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/",
        () => HttpResponse.json(currentIssue),
      ),
      http.post(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/notes/",
        () =>
          HttpResponse.json(
            { detail: "You have already posted that comment." },
            { status: 400 },
          ),
      ),
    );

    const result = await updateIssue.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        status: "resolved",
        assignedTo: undefined,
        issueUrl: undefined,
        regionUrl: null,
        reason: "Resolving because fix deployed",
      },
      serverContext,
    );

    const output = structured(result);
    expect(output.updated).toBe(false);
    expect(output.reasonComment).toEqual({
      status: "already_present",
      text: "Resolving because fix deployed",
      error: null,
    });
  });

  it("strips null bytes from reason before posting as a comment", () => {
    // prepareToolParams runs the Zod schema (including transforms) the same
    // way the MCP server does at runtime, so this exercises the full parse path.
    const prepared = prepareToolParams({
      tool: updateIssue,
      params: {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        reason: "\0 Resolved\0because\0fix deployed \0",
      },
      context: serverContext,
    });
    expect(prepared["reason"]).toBe("Resolvedbecausefix deployed");
  });

  it.each(["\0", " \0 \0 "])(
    "rejects a reason that is empty after removing null bytes: %j",
    (reason) => {
      expect(() =>
        prepareToolParams({
          tool: updateIssue,
          params: {
            organizationSlug: "sentry-mcp-evals",
            issueId: "CLOUDFLARE-MCP-41",
            reason,
          },
          context: serverContext,
        }),
      ).toThrow();
    },
  );

  describe("related issues side quest", () => {
    const relatedUrl =
      "https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/6507376925/related/";
    const resolve = {
      organizationSlug: "sentry-mcp-evals",
      issueId: "CLOUDFLARE-MCP-41",
      status: "resolved" as const,
      assignedTo: undefined,
      issueUrl: undefined,
      regionUrl: null,
    };

    function captureRelatedRequests(
      response: () => Response = () => HttpResponse.json(relatedIssuesFixture),
    ) {
      const requests: URL[] = [];
      mswServer.use(
        http.get(relatedUrl, ({ request }) => {
          requests.push(new URL(request.url));
          return response();
        }),
      );
      return requests;
    }

    it("points out related issues still open after a resolve", async () => {
      const requests = captureRelatedRequests();

      const output = structured(
        await updateIssue.handler(resolve, serverContext),
      );

      expect(requests).toHaveLength(1);
      // Every type that finds issues; the quest doesn't read investigations.
      expect(requests[0]?.searchParams.getAll("type")).toEqual([
        "similar_stacktrace",
        "same_trace",
        "contributing",
        "same_title",
        "same_supergroup",
      ]);
      expect(requests[0]?.searchParams.get("limit")).toBe("5");
      expect(output.updated).toBe(true);
      // CLOUDFLARE-MCP-42 is resolved, so only WEB-1A2 is listed
      expect(output.sideQuests).toEqual([
        {
          id: "related_issues_open",
          tip: "1 issue related to this one is still open. Check whether this change covers it too.",
          details: ["`WEB-1A2` (same trace): `TypeError: Failed to fetch`"],
          next: [
            {
              tool: "get_sentry_resource",
              args: {
                organizationSlug: "sentry-mcp-evals",
                resourceType: "issue",
                resourceId: "WEB-1A2",
              },
            },
          ],
        },
      ]);
    });

    it("points them out after an ignore too", async () => {
      const requests = captureRelatedRequests();

      const output = structured(
        await updateIssue.handler(
          { ...resolve, status: "ignored" as const },
          serverContext,
        ),
      );

      expect(requests).toHaveLength(1);
      expect(output.sideQuests?.map(({ id }) => id)).toEqual([
        "related_issues_open",
      ]);
    });

    it("doesn't look them up when the issue stays open", async () => {
      const requests = captureRelatedRequests();

      const output = structured(
        await updateIssue.handler(
          { ...resolve, status: undefined, priority: "high" },
          serverContext,
        ),
      );

      expect(output.changes.priority).toEqual({ from: "medium", to: "high" });
      expect(requests).toHaveLength(0);
      expect(output).not.toHaveProperty("sideQuests");
    });

    it("leaves them out when the lookup is rate limited", async () => {
      const requests = captureRelatedRequests(() =>
        HttpResponse.json({ detail: "Too many requests" }, { status: 429 }),
      );

      const output = structured(
        await updateIssue.handler(resolve, serverContext),
      );

      expect(requests).toHaveLength(1);
      expect(output.updated).toBe(true);
      expect(output).not.toHaveProperty("sideQuests");
      expect(logIssue).not.toHaveBeenCalled();
    });

    it("leaves them out and reports a server error", async () => {
      captureRelatedRequests(() => HttpResponse.json({}, { status: 500 }));

      const output = structured(
        await updateIssue.handler(resolve, serverContext),
      );

      expect(output.updated).toBe(true);
      expect(output).not.toHaveProperty("sideQuests");
      expect(logIssue).toHaveBeenCalledTimes(1);
    });
  });
});
