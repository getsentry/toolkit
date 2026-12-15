import { mswServer } from "@sentry/mcp-server-mocks";
import { HttpResponse, http } from "msw";
import { expect, it } from "vitest";
import { z } from "zod";
import { getServerContext } from "../../test-setup";
import {
  detailUrl,
  organizationSlug,
  savedQueryId,
  savedQueryRecord,
} from "../../test-utils/explore-saved-query";
import tool from "./get-explore-saved-query";

it("reports a missing saved query when Explore is disabled", async () => {
  mswServer.use(
    http.get(detailUrl, () => new HttpResponse(null, { status: 404 })),
  );
  const params = z
    .object(tool.inputSchema)
    .parse({ organizationSlug, savedQueryId });
  await expect(tool.handler(params, getServerContext())).rejects.toMatchObject({
    status: 404,
  });
});

it("retrieves a saved log visualization and provides its Saved Queries link", async () => {
  mswServer.use(
    http.get(detailUrl, () =>
      HttpResponse.json(
        savedQueryRecord({
          name: "Error logs",
          dataset: "logs",
          projects: [],
          environment: ["production", "staging"],
          query: [
            {
              mode: "aggregate",
              query: "level:error",
              visualize: [
                { yAxes: ["count()"], transformations: ["fill(locf)"] },
              ],
            },
          ],
        }),
      ),
    ),
  );
  const params = z
    .object(tool.inputSchema)
    .parse({ organizationSlug, savedQueryId });
  const result = await tool.handler(params, getServerContext());
  expect(result.structuredContent).toMatchInlineSnapshot(`
    {
      "savedQuery": {
        "dataset": "logs",
        "environment": [
          "production",
          "staging",
        ],
        "expired": false,
        "id": "42",
        "name": "Error logs",
        "projectFilter": {
          "scope": "my",
        },
        "query": [
          {
            "mode": "aggregate",
            "query": "level:error",
            "visualize": [
              {
                "transformations": [
                  "fill(locf)",
                ],
                "yAxes": [
                  "count()",
                ],
              },
            ],
          },
        ],
        "queryPriority": "normal",
        "savedQueriesUrl": "https://test-org.sentry.io/explore/saved-queries/?query=name%3A%22Error+logs%22",
      },
    }
  `);
});
