import {
  eventsFixture,
  issueFixture,
  mswServer,
} from "@sentry/mcp-server-mocks";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { ApiNotFoundError } from "../../api-client/index";
import { getStructuredContent } from "../../test-utils/structured-content";
import getIssueDetails, {
  getIssueDetailsOutputSchema,
} from "./get-issue-details";
import getSentryResource from "./get-sentry-resource";

const organizationSlug = "sentry-mcp-evals";
const issueId = String(issueFixture.id);
const issueUrl = `https://${organizationSlug}.sentry.io/issues/${issueId}/`;
const context = {
  constraints: {},
  accessToken: "access-token",
  userId: "1",
};

describe("issue details environment filtering", () => {
  it("passes environment to the latest event endpoint for get_issue_details and get_sentry_resource", async () => {
    const requestedEnvironments: Array<string[]> = [];
    const requestedCollapse: Array<string[]> = [];
    const base = `https://sentry.io/api/0/organizations/${organizationSlug}`;

    mswServer.use(
      http.get(`${base}/issues/${issueId}/events/latest/`, ({ request }) => {
        const url = new URL(request.url);
        requestedEnvironments.push(url.searchParams.getAll("environment"));
        requestedCollapse.push(url.searchParams.getAll("collapse"));
        const env = url.searchParams.get("environment");
        return HttpResponse.json({
          ...eventsFixture,
          id:
            env === "production"
              ? "prod1111111111111111111111111111"
              : eventsFixture.id,
          tags: [
            ...(eventsFixture.tags ?? []).filter(
              (t) => t.key !== "environment",
            ),
            { key: "environment", value: env ?? "staging" },
          ],
        });
      }),
    );

    // 1. Explicit environment on get_issue_details
    const direct = await getIssueDetails.handler(
      {
        organizationSlug,
        issueId: issueFixture.shortId,
        environment: "production",
        regionUrl: null,
      },
      context,
    );
    const directPayload = getIssueDetailsOutputSchema.parse(
      getStructuredContent(
        direct as Parameters<typeof getStructuredContent>[0],
      ),
    );
    expect(directPayload.event.id).toBe("prod1111111111111111111111111111");

    // 2. Environment from issueUrl query string
    const fromIssueUrl = await getIssueDetails.handler(
      {
        issueUrl: `${issueUrl}?environment=production`,
        regionUrl: null,
      },
      context,
    );
    const fromIssueUrlPayload = getIssueDetailsOutputSchema.parse(
      getStructuredContent(
        fromIssueUrl as Parameters<typeof getStructuredContent>[0],
      ),
    );
    expect(fromIssueUrlPayload.event.id).toBe(
      "prod1111111111111111111111111111",
    );

    // 3. Explicit environment overrides issueUrl query string
    await getIssueDetails.handler(
      {
        issueUrl: `${issueUrl}?environment=staging`,
        environment: "production",
        regionUrl: null,
      },
      context,
    );

    // 4. get_sentry_resource with ?environment= in issue URL
    await getSentryResource.handler(
      { url: `${issueUrl}?environment=production` },
      context,
    );

    // 5. get_sentry_resource with explicit environment
    await getSentryResource.handler(
      {
        url: issueUrl,
        environment: "production",
      },
      context,
    );

    // 6. Without environment, omits the query param
    await getIssueDetails.handler(
      {
        organizationSlug,
        issueId: issueFixture.shortId,
        regionUrl: null,
      },
      context,
    );

    expect(requestedEnvironments).toEqual([
      ["production"],
      ["production"],
      ["production"],
      ["production"],
      ["production"],
      [],
    ]);
    expect(requestedCollapse).toEqual([
      ["adjacentEvents"],
      ["adjacentEvents"],
      ["adjacentEvents"],
      ["adjacentEvents"],
      ["adjacentEvents"],
      ["adjacentEvents"],
    ]);
  });

  it("includes environment in enhanced 404 errors when no event exists for that environment", async () => {
    const base = `https://sentry.io/api/0/organizations/${organizationSlug}`;

    mswServer.use(
      http.get(`${base}/issues/${issueId}/events/latest/`, () =>
        HttpResponse.json(
          { detail: "The requested resource does not exist" },
          { status: 404 },
        ),
      ),
    );

    await expect(
      getIssueDetails.handler(
        {
          organizationSlug,
          issueId: issueFixture.shortId,
          environment: "staging",
          regionUrl: null,
        },
        context,
      ),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiNotFoundError &&
        error.message.includes("environment: 'staging'"),
    );
  });
});
