import { mswServer } from "@sentry/mcp-server-mocks";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { getServerContext } from "../../test-setup";
import {
  assertStructuredOnlyResult,
  getStructuredContent,
} from "../../test-utils/structured-content";
import findInvestigations, {
  findInvestigationsOutputSchema,
} from "./find-investigations";

const organizationSlug = "sentry-mcp-evals";
const path = `https://sentry.io/api/0/organizations/${organizationSlug}/notebooks/`;
const context = getServerContext({ experimentalMode: true });
const input = z.object(findInvestigations.inputSchema);

describe("find_investigations", () => {
  afterEach(() => mswServer.resetHandlers());

  it("returns a summary with a usable ID and investigation link", async () => {
    const result = await findInvestigations.handler(
      input.parse({
        organizationSlug,
        titleQuery: "CHECK",
        trigger: "automation",
      }),
      context,
    );
    assertStructuredOnlyResult(result);
    const data = getStructuredContent(result);
    expect(findInvestigationsOutputSchema.parse(data)).toEqual(data);
    expect(data).toMatchInlineSnapshot(`
      {
        "investigations": [
          {
            "dateUpdated": "2026-06-08T12:00:00Z",
            "id": "73",
            "status": "active",
            "summary": "Cart queries account for most of the delay.",
            "title": "Slow checkout",
            "trigger": {
              "automation": {
                "id": "9",
                "name": "Checkout latency",
              },
              "runId": "18",
              "type": "automation",
            },
            "url": "https://sentry-mcp-evals.sentry.io/seer/investigations/73/",
            "workflowStatus": "succeeded",
          },
        ],
        "nextCursor": null,
      }
    `);
  });

  it("keeps the page when summaries have partial metadata", async () => {
    const trigger = {
      type: "detector",
      automation: null,
      detector: { name: "Latency", type: null },
    };
    mswServer.use(
      http.get(path, () =>
        HttpResponse.json([
          { id: "42" },
          {
            id: "43",
            title: null,
            status: null,
            dateUpdated: null,
            trigger,
          },
        ]),
      ),
    );
    const result = await findInvestigations.handler(
      input.parse({ organizationSlug }),
      context,
    );
    const data = getStructuredContent(result);
    expect(findInvestigationsOutputSchema.parse(data)).toEqual(data);
    const base = `https://${organizationSlug}.sentry.io/seer/investigations`;
    expect(data).toEqual({
      investigations: [
        { id: "42", url: `${base}/42/` },
        {
          id: "43",
          url: `${base}/43/`,
          trigger,
        },
      ],
      nextCursor: null,
    });
  });

  it.each([
    { archived: true },
    { trigger: "me" },
    { titleQuery: "payments" },
    { cursor: "123:0:0" },
  ])("returns no rows when the fixture does not match %j", async (filters) => {
    const result = await findInvestigations.handler(
      input.parse({ organizationSlug, ...filters }),
      context,
    );
    expect(getStructuredContent(result)).toEqual({
      investigations: [],
      nextCursor: null,
    });
  });

  it("forwards the title, trigger and page", async () => {
    const requests: Record<string, string>[] = [];
    mswServer.use(
      http.get(path, ({ request }) => {
        requests.push(Object.fromEntries(new URL(request.url).searchParams));
        return HttpResponse.json([]);
      }),
    );
    await findInvestigations.handler(
      input.parse({
        organizationSlug,
        titleQuery: "  Cart & checkout  ",
        trigger: "automation",
        archived: true,
        limit: 3,
        cursor: "123:0:0",
      }),
      context,
    );
    expect(requests).toEqual([
      {
        query: "Cart & checkout",
        trigger: "automation",
        status: "archived",
        per_page: "3",
        cursor: "123:0:0",
      },
    ]);
  });
});
