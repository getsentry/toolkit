import { afterEach, describe, expect, it } from "vitest";
import { mswServer } from "@sentry/mcp-server-mocks";
import { http, HttpResponse } from "msw";
import type { z } from "zod";
import { ApiPermissionError, UserInputError } from "../../api-client";
import { getServerContext } from "../../test-setup";
import {
  assertStructuredOnlyResult,
  getStructuredContent,
} from "../../test-utils/structured-content.js";
import findInboxItems, {
  findInboxItemsOutputSchema,
} from "./find-inbox-items.js";

type FindInboxItemsOutput = z.infer<typeof findInboxItemsOutputSchema>;

const context = getServerContext({
  experimentalMode: true,
  availableToolNames: new Set(["find_inbox_items", "get_sentry_resource"]),
  directToolNames: new Set(["find_inbox_items", "get_sentry_resource"]),
});

const defaultParams = {
  organizationSlug: "sentry-mcp-evals",
  regionUrl: null,
  readState: "unread" as const,
  archived: false,
  subjectType: null,
  reasons: null,
  recipient: null,
  limit: 25,
  cursor: null,
};

function captureRequests(path: string): URL[] {
  const urls: URL[] = [];
  mswServer.events.on("request:start", ({ request }) => {
    const url = new URL(request.url);
    if (url.pathname === path) urls.push(url);
  });
  return urls;
}

afterEach(() => {
  mswServer.resetHandlers();
  mswServer.events.removeAllListeners();
});

describe("find_inbox_items", () => {
  it("lists unread items with the unread count and a follow-up for the first", async () => {
    const result = await findInboxItems.handler(defaultParams, context);

    assertStructuredOnlyResult(result);
    const structuredContent = getStructuredContent(result);
    expect(findInboxItems.outputSchema).toBe(findInboxItemsOutputSchema);
    expect(findInboxItemsOutputSchema.parse(structuredContent)).toEqual(
      structuredContent,
    );
    expect(structuredContent).toMatchInlineSnapshot(`
      {
        "hasMore": false,
        "items": [
          {
            "eventCount": 2,
            "isUnread": true,
            "issueId": "CLOUDFLARE-MCP-41",
            "itemId": "101",
            "lastActivityAt": "2025-04-15T09:30:00Z",
            "prUrls": [],
            "projectSlug": "cloudflare-mcp",
            "reasons": [
              "assigned",
              "mentioned",
            ],
            "summary": "Jane Developer mentioned you in a comment",
            "title": "Error: Tool list_organizations is already registered",
            "type": "issue",
            "unreadEventCount": 1,
            "url": "https://sentry-mcp-evals.sentry.io/inbox/issue/6507376925/#activity-9001",
          },
          {
            "eventCount": 1,
            "isUnread": true,
            "issueId": "PERF-N1-001",
            "itemId": "102",
            "lastActivityAt": "2025-04-15T08:00:00Z",
            "prUrls": [
              "https://github.com/getsentry/sentry-mcp/pull/1234",
            ],
            "projectSlug": "cloudflare-mcp",
            "reasons": [
              "pr_ready_for_review",
            ],
            "summary": "Seer opened a pull request for you to review",
            "title": "N+1 Query: SELECT * FROM users WHERE id = %s",
            "type": "issue",
            "unreadEventCount": 1,
            "url": "https://sentry-mcp-evals.sentry.io/inbox/issue/7890123456/#activity-9002",
          },
        ],
        "nextCursor": null,
        "organizationSlug": "sentry-mcp-evals",
        "suggestedActions": [
          {
            "arguments": {
              "organizationSlug": "sentry-mcp-evals",
              "resourceId": "CLOUDFLARE-MCP-41",
              "resourceType": "issue",
            },
            "reason": "Inspect the first unread inbox issue.",
            "toolName": "get_sentry_resource",
            "type": "tool_call",
          },
        ],
        "unreadCount": 2,
      }
    `);
    // Upstream fields and internal IDs stay out of the result.
    const serialized = JSON.stringify(structuredContent);
    expect(serialized).not.toContain("latestEvent");
    expect(serialized).not.toContain("seerRunId");
    expect(serialized).not.toContain("commentId");
  });

  it("labels investigations and leaves issue fields empty", async () => {
    const result = await findInboxItems.handler(
      { ...defaultParams, readState: "read" },
      context,
    );

    const structuredContent =
      getStructuredContent<FindInboxItemsOutput>(result);
    expect(structuredContent.items).toEqual([
      expect.objectContaining({
        itemId: "103",
        type: "investigation",
        title: "Checkout latency spike after the 4.2 deploy",
        issueId: null,
        projectSlug: null,
        reasons: ["added_to_investigation", "investigation_completed"],
        isUnread: false,
      }),
    ]);
    // Read items get no follow-up.
    expect(structuredContent.suggestedActions).toEqual([]);
  });

  it("lists archived items only when asked", async () => {
    const listRequests = captureRequests(
      "/api/0/organizations/sentry-mcp-evals/inbox/",
    );

    const result = await findInboxItems.handler(
      { ...defaultParams, readState: "all", archived: true },
      context,
    );

    const structuredContent =
      getStructuredContent<FindInboxItemsOutput>(result);
    expect(structuredContent.items.map((item) => item.itemId)).toEqual(["104"]);
    expect(listRequests[0]?.searchParams.get("is_archived")).toBe("true");
  });

  it("sends reasons, recipient, and subject type as Sentry filters", async () => {
    const listRequests = captureRequests(
      "/api/0/organizations/sentry-mcp-evals/inbox/",
    );
    const countRequests = captureRequests(
      "/api/0/organizations/sentry-mcp-evals/inbox/count/",
    );

    await findInboxItems.handler(
      {
        ...defaultParams,
        readState: "all",
        subjectType: "investigation",
        reasons: ["mentioned"],
        recipient: "my_teams",
        limit: 10,
        cursor: "0:25:0",
      },
      context,
    );

    const [list] = listRequests;
    expect(list?.searchParams.getAll("subject_type")).toEqual(["notebook"]);
    expect(list?.searchParams.getAll("event_type")).toEqual([
      "issue.user_mentioned",
      "issue.team_mentioned",
      "notebook.user_mentioned",
      "notebook.team_mentioned",
    ]);
    expect(list?.searchParams.getAll("recipient")).toEqual(["team"]);
    expect(list?.searchParams.get("per_page")).toBe("10");
    expect(list?.searchParams.get("cursor")).toBe("0:25:0");
    // `all` sends no read filter; the count always counts unread items.
    expect(list?.searchParams.has("is_read")).toBe(false);
    // Sentry leaves archived items out by default.
    expect(list?.searchParams.has("is_archived")).toBe(false);
    const [count] = countRequests;
    expect(count?.searchParams.get("is_read")).toBe("false");
    expect(count?.searchParams.getAll("recipient")).toEqual(["team"]);
  });

  it("keeps the items when Sentry cannot count them", async () => {
    mswServer.use(
      http.get("*/api/0/organizations/:org/inbox/count/", () =>
        HttpResponse.json({ detail: "Invalid filter" }, { status: 400 }),
      ),
    );

    const result = await findInboxItems.handler(defaultParams, context);

    const structuredContent =
      getStructuredContent<FindInboxItemsOutput>(result);
    expect(structuredContent.unreadCount).toBeNull();
    expect(structuredContent.items).toHaveLength(2);
  });

  it("keeps items about a subject type Sentry adds later", async () => {
    mswServer.use(
      http.get("*/api/0/organizations/:org/inbox/", () =>
        HttpResponse.json([
          {
            id: "201",
            subject: {
              id: "77",
              type: "monitor",
              title: "nightly-backup missed a check-in",
              metadata: {},
            },
            url: "https://sentry-mcp-evals.sentry.io/inbox/monitor/77/",
            subtitle: "You were assigned a monitor",
            eventTypes: ["monitor.user_assigned"],
            eventCount: 1,
            unreadEventCount: 1,
            latestEvent: {
              id: "6001",
              type: "monitor.user_assigned",
              data: {},
              summary: "You were assigned a monitor",
              isUnread: true,
              dateAdded: "2025-04-15T10:00:00Z",
            },
            isUnread: true,
            lastActivityAt: "2025-04-15T10:00:00Z",
            lastReadAt: null,
          },
        ]),
      ),
    );

    const result = await findInboxItems.handler(defaultParams, context);

    const structuredContent =
      getStructuredContent<FindInboxItemsOutput>(result);
    expect(findInboxItemsOutputSchema.parse(structuredContent)).toEqual(
      structuredContent,
    );
    expect(structuredContent.items).toEqual([
      expect.objectContaining({
        itemId: "201",
        type: "monitor",
        issueId: null,
        projectSlug: null,
        reasons: ["monitor.user_assigned"],
      }),
    ]);
    expect(structuredContent.suggestedActions).toEqual([]);
  });

  it("explains that a token without a user has no inbox", async () => {
    mswServer.use(
      http.get("*/api/0/organizations/:org/inbox/", () =>
        HttpResponse.json(
          {
            detail: {
              code: "user-required",
              message: "This action requires a user.",
              extra: null,
            },
          },
          { status: 403 },
        ),
      ),
    );

    const call = findInboxItems.handler(defaultParams, context);

    await expect(call).rejects.toThrow(UserInputError);
    await expect(call).rejects.toThrow("such as an org auth token");
  });

  describe("without the inbox:read scope", () => {
    function denyInboxScope() {
      mswServer.use(
        http.get("*/api/0/organizations/:org/inbox/", () =>
          HttpResponse.json(
            { detail: "You do not have permission to perform this action." },
            {
              status: 403,
              headers: {
                "WWW-Authenticate":
                  'Bearer error="insufficient_scope", scope="inbox:read"',
              },
            },
          ),
        ),
      );
    }

    it("names the login command when the server can add a scope", async () => {
      denyInboxScope();

      const call = findInboxItems.handler(defaultParams, {
        ...context,
        loginWithScopesCommand: (scopes) =>
          `sentry auth refresh --scope org:read,${scopes.join(",")}`,
      });

      await expect(call).rejects.toThrow(ApiPermissionError);
      await expect(call).rejects.toThrow(
        "Log in again with the default scopes plus inbox:read and inbox:write: `sentry auth refresh --scope org:read,inbox:read,inbox:write`.",
      );
    });

    it("leaves the missing scope error alone otherwise", async () => {
      denyInboxScope();

      const error = await findInboxItems
        .handler(defaultParams, context)
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ApiPermissionError);
      expect((error as ApiPermissionError).acceptedScopes).toEqual([
        "inbox:read",
      ]);
      expect((error as ApiPermissionError).message).not.toContain(
        "Log in again",
      );
    });
  });
});
