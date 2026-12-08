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

it.each([
  {},
  { itemIds: [] },
  { itemIds: ["bad"] },
  { all: true, itemIds: ["101"] },
])(
  "rejects unsafe selections (%j) before removing anything",
  async (selection) => {
    let requests = 0;
    mswServer.use(
      http.delete(url, () => {
        requests++;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    await expect(update({ action: "remove", ...selection })).rejects.toThrow();
    expect(requests).toBe(0);
  },
);

it("asks for a selection when neither itemIds nor all is set", async () => {
  await expect(update({ action: "mark_read" })).rejects.toThrow(
    new UserInputError("Pass either itemIds or all: true."),
  );
});

it("names the missing scope when Sentry denies an Inbox change", async () => {
  mswServer.use(
    http.delete(url, () =>
      HttpResponse.json(
        { detail: "You do not have permission to perform this action." },
        { status: 403 },
      ),
    ),
  );
  await expect(update({ action: "remove", itemIds: ["101"] })).rejects.toThrow(
    "Changing your Inbox needs the inbox:write scope.",
  );
});
