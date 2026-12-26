import { getActiveSpan } from "@sentry/core";
import { issueFixture } from "@sentry/mcp-server-mocks";
import { describe, expect, it, vi } from "vitest";
import getIssueDetails from "./get-issue-details";

vi.mock("@sentry/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@sentry/core")>();
  return { ...actual, getActiveSpan: vi.fn() };
});

describe("issue side quest analytics", () => {
  it("puts the issue's project on the span", async () => {
    const setAttributes = vi.fn();
    vi.mocked(getActiveSpan).mockReturnValue({
      setAttributes,
      setAttribute: vi.fn(),
    } as unknown as ReturnType<typeof getActiveSpan>);

    await getIssueDetails.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        issueId: "CLOUDFLARE-MCP-41",
        eventId: undefined,
        issueUrl: undefined,
        regionUrl: null,
      },
      {
        constraints: {},
        accessToken: "access-token",
        userId: "1",
        experimentalMode: true,
      },
    );

    // the fixture's event has a source map error and an IP-only user
    const projectId = String(issueFixture.project.id);
    expect(setAttributes).toHaveBeenCalledWith(
      expect.objectContaining({
        "app.side_quest.js_source_maps.project_ids": projectId,
        "app.side_quest.missing_user_identity.project_ids": projectId,
      }),
    );
  });
});
