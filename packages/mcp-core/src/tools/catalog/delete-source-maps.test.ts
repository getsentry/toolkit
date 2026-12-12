import { mswServer } from "@sentry/mcp-server-mocks";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import {
  assertStructuredOnlyResult,
  getStructuredContent,
} from "../../test-utils/structured-content.js";
import deleteSourceMaps, {
  deleteSourceMapsOutputSchema,
} from "./delete-source-maps.js";

const context = {
  constraints: {
    organizationSlug: null,
  },
  accessToken: "access-token",
  userId: "1",
};

const ARTIFACT_BUNDLES_URL =
  "https://sentry.io/api/0/projects/sentry-mcp-evals/cloudflare-mcp/files/artifact-bundles/";
const KNOWN_BUNDLE_ID = "7227e105-744e-4066-8c69-3e5e344723fc";
const MISSING_BUNDLE_ID = "00000000-0000-4000-8000-000000000000";

describe("delete_source_maps", () => {
  it("deletes each bundle and reports the ones not found", async () => {
    const result = await deleteSourceMaps.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        regionUrl: null,
        projectSlug: "cloudflare-mcp",
        bundleIds: [KNOWN_BUNDLE_ID, MISSING_BUNDLE_ID],
      },
      context,
    );

    assertStructuredOnlyResult(result);
    const structuredContent = getStructuredContent(result);
    expect(deleteSourceMapsOutputSchema.parse(structuredContent)).toEqual(
      structuredContent,
    );
    expect(structuredContent).toMatchInlineSnapshot(`
      {
        "deletedBundleIds": [
          "7227e105-744e-4066-8c69-3e5e344723fc",
        ],
        "notFoundBundleIds": [
          "00000000-0000-4000-8000-000000000000",
        ],
        "projectSlug": "cloudflare-mcp",
      }
    `);
  });

  it("sends one DELETE per unique bundle ID", async () => {
    const deletedIds: (string | null)[] = [];
    mswServer.use(
      http.delete(ARTIFACT_BUNDLES_URL, ({ request }) => {
        deletedIds.push(new URL(request.url).searchParams.get("bundleId"));
        return new HttpResponse(null, { status: 204 });
      }),
    );

    await deleteSourceMaps.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        regionUrl: null,
        projectSlug: "cloudflare-mcp",
        bundleIds: [KNOWN_BUNDLE_ID, KNOWN_BUNDLE_ID, MISSING_BUNDLE_ID],
      },
      context,
    );

    expect(deletedIds).toEqual([KNOWN_BUNDLE_ID, MISSING_BUNDLE_ID]);
  });

  it("rejects a bundle ID that is not a UUID", () => {
    expect(
      deleteSourceMaps.inputSchema.bundleIds.safeParse(["frontend@1.2.3"])
        .success,
    ).toBe(false);
  });

  it("rejects a project outside the project constraint", async () => {
    await expect(
      deleteSourceMaps.handler(
        {
          organizationSlug: "sentry-mcp-evals",
          regionUrl: null,
          projectSlug: "cloudflare-mcp",
          bundleIds: [KNOWN_BUNDLE_ID],
        },
        {
          ...context,
          constraints: { organizationSlug: null, projectSlug: "other" },
        },
      ),
    ).rejects.toThrow("outside the active project constraint");
  });
});
