import { mswServer } from "@sentry/mcp-server-mocks";
import { HttpResponse, http } from "msw";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { UserInputError } from "../../errors";
import { getServerContext } from "../../test-setup";
import updateInboxItems from "./update-inbox-items";

const org = "sentry-mcp-evals";
const url = `https://sentry.io/api/0/organizations/${org}/inbox/`;

afterEach(() => {
  mswServer.resetHandlers();
});

async function update(args: Record<string, unknown>) {
  const params = z
    .object(updateInboxItems.inputSchema)
    .parse({ organizationSlug: org, ...args });
  return await updateInboxItems.handler(params, getServerContext());
}

it("changes read state for selected IDs or an explicit whole Inbox", async () => {
  const requests: { ids: string[]; body: unknown }[] = [];
  mswServer.use(
    http.put(url, async ({ request }) => {
      const ids = new URL(request.url).searchParams.getAll("id");
      requests.push({ ids, body: await request.json() });
      return HttpResponse.json({ updatedCount: 2 });
    }),
  );
  const read = await update({
    action: "mark_read",
    itemIds: ["101", "101", "102"],
  });
  expect(read.structuredContent).toMatchInlineSnapshot(`
    {
      "action": "mark_read",
      "matchedCount": 2,
      "selection": [
        "101",
        "102",
      ],
    }
  `);
  const unread = await update({ action: "mark_unread", all: true });
  expect(unread.structuredContent).toEqual({
    action: "mark_unread",
    selection: "all",
    matchedCount: 2,
  });
  expect(requests).toEqual([
    { ids: ["101", "102"], body: { isRead: true } },
    { ids: [], body: { isRead: false } },
  ]);
});

it("archives the entire Inbox only with an explicit all selection", async () => {
  mswServer.use(
    http.put(url, async ({ request }) => {
      expect(new URL(request.url).searchParams.has("id")).toBe(false);
      expect(await request.json()).toEqual({ isArchived: true });
      return HttpResponse.json({ updatedCount: 2 });
    }),
  );
  const result = await update({ action: "archive", all: true });
  expect(result.structuredContent).toEqual({
    action: "archive",
    selection: "all",
    matchedCount: 2,
  });
});

it.each([{ itemIds: ["101", "102", "104"] }, { all: true }])(
  "unarchives only archived items for %j",
  async (selection) => {
    // Only 104 is archived, and it is already read.
    const result = await update({ action: "unarchive", ...selection });
    expect(result.structuredContent).toEqual({
      action: "unarchive",
      selection: selection.itemIds ?? "all",
      matchedCount: 1,
    });
  },
);

it("rejects the old remove action", async () => {
  await expect(update({ action: "remove", itemIds: ["101"] })).rejects.toThrow(
    z.ZodError,
  );
});

it.each([
  {},
  { itemIds: [] },
  { itemIds: ["bad"] },
  { all: true, itemIds: ["101"] },
])(
  "rejects unsafe selections (%j) before archiving anything",
  async (selection) => {
    let requests = 0;
    mswServer.use(
      http.put(url, () => {
        requests++;
        return HttpResponse.json({ updatedCount: 2 });
      }),
    );
    await expect(update({ action: "archive", ...selection })).rejects.toThrow();
    expect(requests).toBe(0);
  },
);

it("asks for a selection when neither itemIds nor all is set", async () => {
  await expect(update({ action: "mark_read" })).rejects.toThrow(
    new UserInputError("Pass either itemIds or all: true."),
  );
});
