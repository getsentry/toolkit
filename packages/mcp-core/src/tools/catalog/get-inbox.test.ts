import { mswServer } from "@sentry/mcp-server-mocks";
import { HttpResponse, http } from "msw";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { getServerContext } from "../../test-setup";
import getInbox from "./get-inbox";

const org = "sentry-mcp-evals";
const url = `https://sentry.io/api/0/organizations/${org}/inbox/`;

afterEach(() => {
  mswServer.resetHandlers();
});

function get(args: Record<string, unknown>) {
  const params = z
    .object(getInbox.inputSchema)
    .parse({ organizationSlug: org, ...args });
  return getInbox.handler(params, getServerContext());
}

const event = {
  id: "9001",
  type: "issue.user_mentioned",
  actor: { type: "user", id: "42", name: "Jane Doe" },
  data: { commentId: "555" },
  summary: "Mentioned you in a comment",
  isUnread: true,
  dateAdded: "2026-11-15T10:00:00Z",
};

it("lists filtered items", async () => {
  const item = {
    id: "101",
    subject: {
      id: "123",
      type: "issue",
      title: "TypeError",
      metadata: { shortId: "API-1", project: { id: "11", slug: "api" } },
    },
    url: "https://sentry-mcp-evals.sentry.io/inbox/issue/123/",
    subtitle: event.summary,
    eventTypes: [event.type],
    eventCount: 1,
    unreadEventCount: 1,
    isUnread: true,
    lastActivityAt: event.dateAdded,
  };
  mswServer.use(
    http.get(url, ({ request }) => {
      const query = new URL(request.url).searchParams;
      expect(query.getAll("event_type")).toEqual([
        event.type,
        "issue.user_assigned",
      ]);
      expect(Object.fromEntries(query)).toMatchObject({
        subject_type: "issue",
        subject_id: "123",
        recipient: "user",
        is_read: "false",
        cursor: "before",
        per_page: "10",
      });
      return HttpResponse.json(
        [{ ...item, latestEvent: event, lastReadAt: null }],
        {
          headers: {
            Link: `<${url}?cursor=after>; rel="next"; results="true"; cursor="after"`,
          },
        },
      );
    }),
  );
  const list = await get({
    limit: 10,
    cursor: "before",
    isRead: false,
    recipients: ["user"],
    subjectTypes: ["issue"],
    subjectId: "123",
    eventTypes: [event.type, "issue.user_assigned"],
  });
  expect(list.structuredContent).toEqual({
    items: [item],
    nextCursor: "after",
  });
});

it("keeps valid history events and the next cursor when Sentry returns a null event", async () => {
  const eventsUrl = `${url}101/events/`;
  mswServer.use(
    http.get(eventsUrl, ({ request }) => {
      expect(Object.fromEntries(new URL(request.url).searchParams)).toEqual({
        cursor: "before",
        per_page: "10",
      });
      return HttpResponse.json(
        [null, { ...event, actor: { ...event.actor, avatar: null } }],
        {
          headers: {
            Link: `<${eventsUrl}?cursor=after>; rel="next"; results="true"; cursor="after"`,
          },
        },
      );
    }),
  );
  const history = await get({ itemId: "101", cursor: "before", limit: 10 });
  expect(history.structuredContent).toMatchInlineSnapshot(`
    {
      "events": [
        {
          "actor": {
            "id": "42",
            "name": "Jane Doe",
            "type": "user",
          },
          "data": {
            "commentId": "555",
          },
          "dateAdded": "2026-11-15T10:00:00Z",
          "id": "9001",
          "isUnread": true,
          "summary": "Mentioned you in a comment",
          "type": "issue.user_mentioned",
        },
      ],
      "itemId": "101",
      "nextCursor": "after",
    }
  `);
});

it("preserves event data for PR reviews and mentions", async () => {
  const history = await get({ itemId: "101" });
  expect(history.structuredContent).toMatchInlineSnapshot(`
    {
      "events": [
        {
          "actor": {
            "id": null,
            "name": "Sentry",
            "type": "system",
          },
          "data": {
            "activityId": "778",
            "prUrls": [
              "https://github.com/getsentry/sentry-mcp-evals/pull/42",
            ],
            "seerRunId": "31",
          },
          "dateAdded": "2026-11-15T11:00:00Z",
          "id": "9002",
          "isUnread": true,
          "summary": "Seer opened a pull request for review",
          "type": "issue.pr_ready_for_review",
        },
        {
          "actor": {
            "id": "1",
            "name": "Jane Developer",
            "type": "user",
          },
          "data": {
            "commentId": "555",
          },
          "dateAdded": "2026-11-15T10:00:00Z",
          "id": "9001",
          "isUnread": false,
          "summary": "Jane Developer mentioned you in a comment",
          "type": "issue.user_mentioned",
        },
      ],
      "itemId": "101",
      "nextCursor": null,
    }
  `);
});

it("names the missing scope when Sentry denies Inbox access", async () => {
  mswServer.use(
    http.get(url, () =>
      HttpResponse.json(
        { detail: "You do not have permission to perform this action." },
        { status: 403 },
      ),
    ),
  );
  await expect(get({})).rejects.toThrow(
    "Reading your Inbox needs the inbox:read scope.",
  );
});

it.each([{ isRead: false }, { excludeRecipients: ["team"] }])(
  "rejects list filters %j on an item's history",
  async (filters) => {
    await expect(get({ itemId: "101", ...filters })).rejects.toThrow(
      "Filters apply only",
    );
  },
);

it.each([{ subjectTypes: null }, { subjectTypes: ["issue", "notebook"] }])(
  "rejects a subject ID with subjectTypes set to %j",
  async ({ subjectTypes }) => {
    await expect(get({ subjectId: "123", subjectTypes })).rejects.toThrow(
      "subjectId requires exactly one entry in subjectTypes",
    );
  },
);

it("points to the Inbox list when a history item is missing", async () => {
  mswServer.use(
    http.get(
      `${url}101/events/`,
      () => new HttpResponse(null, { status: 404 }),
    ),
  );
  await expect(get({ itemId: "101" })).rejects.toThrow(
    "List active items with get_inbox.",
  );
});
