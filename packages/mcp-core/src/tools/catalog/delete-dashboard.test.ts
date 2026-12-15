import { dashboardDetailsFixture, mswServer } from "@sentry/mcp-server-mocks";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import { createTestContext } from "../../test-utils/context";
import {
  assertStructuredOnlyResult,
  getStructuredContent,
} from "../../test-utils/structured-content";
import deleteDashboard from "./delete-dashboard";

const context = createTestContext();
const params = {
  organizationSlug: "sentry-mcp-evals",
  regionUrl: null,
  dashboardId: "101",
};
const endpoint =
  "https://sentry.io/api/0/organizations/sentry-mcp-evals/dashboards/101/";

function useDeleteHandler() {
  const writes: string[] = [];
  mswServer.use(
    http.delete(endpoint, ({ request }) => {
      writes.push(request.url);
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return writes;
}

describe("delete_dashboard", () => {
  it("deletes a dashboard and names it", async () => {
    const writes = useDeleteHandler();
    const result = await deleteDashboard.handler(params, context);

    expect(writes).toEqual([endpoint]);
    assertStructuredOnlyResult(result);
    expect(getStructuredContent(result)).toMatchInlineSnapshot(`
      {
        "dashboardId": "101",
        "success": true,
        "title": "Errors Overview",
      }
    `);
  });

  it("refuses to delete a prebuilt dashboard", async () => {
    const writes = useDeleteHandler();
    mswServer.use(
      http.get(
        endpoint,
        () => HttpResponse.json({ ...dashboardDetailsFixture, prebuiltId: 1 }),
        { once: true },
      ),
    );
    await expect(deleteDashboard.handler(params, context)).rejects.toThrow(
      "is a prebuilt Sentry dashboard",
    );
    expect(writes).toEqual([]);
  });

  it("refuses to delete a dashboard outside the constrained project", async () => {
    const writes = useDeleteHandler();
    await expect(
      deleteDashboard.handler(
        params,
        // The fixture dashboard shows a different project.
        createTestContext({ constraints: { projectSlug: "cloudflare-mcp" } }),
      ),
    ).rejects.toThrow("outside the active project constraint");
    expect(writes).toEqual([]);
  });
});
