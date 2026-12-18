import { afterEach, describe, expect, it } from "vitest";
import { mswServer } from "@sentry/mcp-server-mocks";
import { UserInputError } from "../../api-client";
import { getServerContext } from "../../test-setup";
import {
  assertStructuredOnlyResult,
  getStructuredContent,
} from "../../test-utils/structured-content.js";
import updateInboxItems, {
  updateInboxItemsOutputSchema,
} from "./update-inbox-items.js";

const context = getServerContext();

const INBOX_PATH = "/api/0/organizations/sentry-mcp-evals/inbox/";

type RecordedRequest = { method: string; url: URL; request: Request };

/** Records inbox requests in order; read a body with `request.json()`. */
function recordInboxRequests(): RecordedRequest[] {
  const requests: RecordedRequest[] = [];
  mswServer.events.on("request:start", ({ request }) => {
    const url = new URL(request.url);
    if (url.pathname.startsWith(INBOX_PATH)) {
      requests.push({
        method: request.method,
        url,
        request: request.clone(),
      });
    }
  });
  return requests;
}

function params(
  overrides: Partial<Parameters<typeof updateInboxItems.handler>[0]>,
) {
  return {
    organizationSlug: "sentry-mcp-evals",
    regionUrl: null,
    action: "mark_read" as const,
    itemIds: null,
    allItems: false,
    ...overrides,
  };
}

afterEach(() => {
  mswServer.resetHandlers();
  mswServer.events.removeAllListeners();
});

describe("update_inbox_items", () => {
  it("marks the named items read", async () => {
    const requests = recordInboxRequests();

    const result = await updateInboxItems.handler(
      params({ itemIds: ["101", "102"] }),
      context,
    );

    assertStructuredOnlyResult(result);
    const structuredContent = getStructuredContent(result);
    expect(updateInboxItems.outputSchema).toBe(updateInboxItemsOutputSchema);
    expect(updateInboxItemsOutputSchema.parse(structuredContent)).toEqual(
      structuredContent,
    );
    expect(structuredContent).toMatchInlineSnapshot(`
      {
        "action": "mark_read",
        "itemCount": 2,
        "notes": [],
        "organizationSlug": "sentry-mcp-evals",
      }
    `);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("PUT");
    expect(requests[0]?.url.searchParams.getAll("id")).toEqual(["101", "102"]);
    expect(await requests[0]?.request.json()).toEqual({ isRead: true });
  });

  it("marks every item read only when asked for all of them", async () => {
    const requests = recordInboxRequests();

    const result = await updateInboxItems.handler(
      params({ allItems: true }),
      context,
    );

    expect(getStructuredContent(result)).toMatchObject({ itemCount: 3 });
    expect(requests[0]?.method).toBe("PUT");
    expect([...(requests[0]?.url.searchParams.keys() ?? [])]).toEqual([]);
  });

  it("archives the named items", async () => {
    const requests = recordInboxRequests();

    const result = await updateInboxItems.handler(
      params({ action: "archive", itemIds: ["101", "999"] }),
      context,
    );

    expect(getStructuredContent(result)).toMatchInlineSnapshot(`
      {
        "action": "archive",
        "itemCount": 1,
        "notes": [
          "1 of the 2 items were not in the inbox.",
          "Archived items return to the inbox when they get new activity.",
        ],
        "organizationSlug": "sentry-mcp-evals",
      }
    `);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("PUT");
    expect(requests[0]?.url.searchParams.getAll("id")).toEqual(["101", "999"]);
    expect(await requests[0]?.request.json()).toEqual({ isArchived: true });
  });

  it("unarchives archived items", async () => {
    const requests = recordInboxRequests();

    const result = await updateInboxItems.handler(
      params({ action: "unarchive", itemIds: ["104"] }),
      context,
    );

    expect(getStructuredContent(result)).toMatchObject({
      itemCount: 1,
      notes: [],
    });
    // Sentry picks archived items for an unarchive, so no archive filter.
    expect(requests[0]?.url.searchParams.has("is_archived")).toBe(false);
    expect(await requests[0]?.request.json()).toEqual({ isArchived: false });
  });

  it("says so when unarchiving items that are not archived", async () => {
    await expect(
      updateInboxItems.handler(
        params({ action: "unarchive", itemIds: ["101"] }),
        context,
      ),
    ).rejects.toThrow("None of these items are archived.");
  });

  it("rejects IDs that match no item", async () => {
    await expect(
      updateInboxItems.handler(params({ itemIds: ["999"] }), context),
    ).rejects.toThrow(
      "None of these items are in the inbox. Use find_inbox_items for current item IDs.",
    );
  });

  it("never sends an unfiltered change", async () => {
    const requests = recordInboxRequests();

    await expect(updateInboxItems.handler(params({}), context)).rejects.toThrow(
      UserInputError,
    );
    await expect(
      updateInboxItems.handler(
        params({ itemIds: ["101"], allItems: true }),
        context,
      ),
    ).rejects.toThrow("not both");
    // Sentry would archive every item, so archiving always needs IDs.
    await expect(
      updateInboxItems.handler(
        params({ action: "archive", allItems: true }),
        context,
      ),
    ).rejects.toThrow("allItems works only with mark_read");
    expect(requests).toEqual([]);
  });
});
