import { mswServer } from "@sentry/mcp-server-mocks";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import {
  assertStructuredOnlyResult,
  getStructuredContent,
} from "../../test-utils/structured-content.js";
import findSourceMaps, {
  findSourceMapsOutputSchema,
} from "./find-source-maps.js";

const context = {
  constraints: {
    organizationSlug: null,
  },
  accessToken: "access-token",
  userId: "1",
};

const ARTIFACT_BUNDLES_URL =
  "https://sentry.io/api/0/projects/sentry-mcp-evals/cloudflare-mcp/files/artifact-bundles/";

describe("find_source_maps", () => {
  it("lists a project's artifact bundles", async () => {
    const result = await findSourceMaps.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        regionUrl: null,
        projectSlug: "cloudflare-mcp",
        limit: 25,
      },
      context,
    );

    assertStructuredOnlyResult(result);
    const structuredContent = getStructuredContent(result);
    expect(findSourceMapsOutputSchema.parse(structuredContent)).toEqual(
      structuredContent,
    );
    expect(structuredContent).toMatchInlineSnapshot(`
      {
        "bundles": [
          {
            "bundleId": "7227e105-744e-4066-8c69-3e5e344723fc",
            "dateModified": "2025-04-13T19:12:35Z",
            "dateUploaded": "2025-04-13T19:12:35Z",
            "fileCount": 4,
            "releases": [
              {
                "dist": null,
                "release": "frontend@1.2.3",
              },
            ],
          },
        ],
        "nextCursor": null,
      }
    `);
  });

  it("sends the query, cursor, and limit", async () => {
    let requestUrl: URL | undefined;
    mswServer.use(
      http.get(ARTIFACT_BUNDLES_URL, ({ request }) => {
        requestUrl = new URL(request.url);
        return HttpResponse.json([], {
          headers: {
            Link: '<https://sentry.io/api/0/projects/sentry-mcp-evals/cloudflare-mcp/files/artifact-bundles/?cursor=0:20:0>; rel="next"; results="true"; cursor="0:20:0"',
          },
        });
      }),
    );

    const result = await findSourceMaps.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        regionUrl: null,
        projectSlug: "cloudflare-mcp",
        query: "frontend@1.2.3",
        cursor: "0:10:0",
        limit: 10,
      },
      context,
    );

    expect(requestUrl?.searchParams.get("query")).toBe("frontend@1.2.3");
    expect(requestUrl?.searchParams.get("cursor")).toBe("0:10:0");
    expect(requestUrl?.searchParams.get("per_page")).toBe("10");
    expect(getStructuredContent(result)).toEqual({
      bundles: [],
      nextCursor: "0:20:0",
    });
  });

  it("rejects a project outside the project constraint", async () => {
    await expect(
      findSourceMaps.handler(
        {
          organizationSlug: "sentry-mcp-evals",
          regionUrl: null,
          projectSlug: "cloudflare-mcp",
          limit: 25,
        },
        {
          ...context,
          constraints: { organizationSlug: null, projectSlug: "other" },
        },
      ),
    ).rejects.toThrow("outside the active project constraint");
  });
});
