import { mswServer } from "@sentry/mcp-server-mocks";
import { HttpResponse, http } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getServerContext } from "../../test-setup.js";
import {
  assertStructuredOnlyResult,
  getStructuredContent,
} from "../../test-utils/structured-content.js";
import type { SearchEventsStructuredContent } from "../support/search-events/structured";
import searchErrors, { searchErrorsOutputSchema } from "./search-errors";

vi.mock("../../internal/agents/provider-factory", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../internal/agents/provider-factory")
  >()),
  hasAgentProvider: () => false,
}));

type SearchErrorsParams = Parameters<typeof searchErrors.handler>[0];

const baseParams: Omit<SearchErrorsParams, "query"> = {
  organizationSlug: "test-org",
  regionUrl: null,
  projectSlug: null,
  fields: null,
  sort: null,
  period: "24h",
  limit: 10,
};

function mockEventsValidation() {
  mswServer.use(
    http.get(
      "https://sentry.io/api/0/organizations/test-org/events/validate/",
      () =>
        HttpResponse.json({
          valid: true,
          projects: [],
          dataset: [],
          environment: [],
          field: [],
          query: { valid: true, error: null, fields: [] },
          orderby: [],
        }),
    ),
  );
}

async function runSearch(
  params: Partial<SearchErrorsParams> & { query: string },
  context = getServerContext(),
) {
  const result = await searchErrors.handler(
    { ...baseParams, ...params },
    context,
  );
  assertStructuredOnlyResult(result);
  const structuredContent =
    getStructuredContent<SearchEventsStructuredContent>(result);
  expect(searchErrorsOutputSchema.parse(structuredContent)).toEqual(
    structuredContent,
  );
  return structuredContent;
}

describe("search_errors structured output", () => {
  beforeEach(() => {
    mockEventsValidation();
  });

  it("returns requested fields, issue links, and an issue follow-up", async () => {
    mswServer.use(
      http.get("https://sentry.io/api/0/organizations/test-org/events/", () =>
        HttpResponse.json({
          data: [
            {
              issue: "CLOUDFLARE-MCP-41",
              title: "TypeError: Cannot read properties of undefined",
              project: "cloudflare-mcp",
              timestamp: "2025-01-15T10:30:00+00:00",
              level: "error",
              message: "Cannot read properties of undefined",
              "error.type": "TypeError",
              culprit: "src/handler.ts",
              secretBackendField: "must-not-leak",
            },
          ],
        }),
      ),
    );

    const structuredContent = await runSearch({ query: "level:error" });

    expect(JSON.stringify(structuredContent).includes("must-not-leak")).toBe(
      false,
    );
    expect(structuredContent).toMatchInlineSnapshot(`
      {
        "executedSearch": {
          "dataset": "errors",
          "fields": [
            "issue",
            "title",
            "project",
            "timestamp",
            "level",
            "message",
            "error.type",
            "culprit",
            "user.email",
            "user.id",
          ],
          "query": "level:error",
          "sort": "-timestamp",
          "timeRange": {
            "end": null,
            "start": null,
            "statsPeriod": "24h",
          },
        },
        "notes": [],
        "presentationHint": "Useful details to surface include severity, event IDs, and links. Please tell the user this dashboard link is available if they want to open the results in Sentry.",
        "query": "level:error",
        "resultType": "samples",
        "results": [
          {
            "links": {
              "issueUrl": "https://test-org.sentry.io/issues/CLOUDFLARE-MCP-41",
            },
            "values": {
              "culprit": "src/handler.ts",
              "error.type": "TypeError",
              "issue": "CLOUDFLARE-MCP-41",
              "level": "error",
              "message": "Cannot read properties of undefined",
              "project": "cloudflare-mcp",
              "timestamp": "2025-01-15T10:30:00+00:00",
              "title": "TypeError: Cannot read properties of undefined",
            },
          },
        ],
        "suggestedActions": [
          {
            "arguments": {
              "organizationSlug": "test-org",
              "resourceId": "CLOUDFLARE-MCP-41",
              "resourceType": "issue",
            },
            "reason": "Inspect the first matching issue.",
            "toolName": "get_sentry_resource",
            "type": "tool_call",
          },
        ],
        "url": "https://test-org.sentry.io/explore/discover/homepage/?dataset=errors&queryDataset=error-events&query=level%3Aerror&project=-1&field=issue&field=title&field=project&field=timestamp&field=level&field=message&field=error.type&field=culprit&field=user.email&field=user.id&sort=-timestamp&statsPeriod=24h&yAxis=count%28%29",
      }
    `);
  });

  it("searches every accessible project when projectSlug is omitted", async () => {
    // Without `project`, Sentry only searches the user's team projects and
    // rejects the search when the user is on no team.
    const projectParams: (string | null)[] = [];
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/validate/",
        ({ request }) => {
          projectParams.push(new URL(request.url).searchParams.get("project"));
          return HttpResponse.json({
            valid: true,
            projects: [],
            dataset: [],
            environment: [],
            field: [],
            query: { valid: true, error: null, fields: [] },
            orderby: [],
          });
        },
      ),
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          projectParams.push(new URL(request.url).searchParams.get("project"));
          return HttpResponse.json({ data: [] });
        },
      ),
    );

    await runSearch({ query: "level:error" });

    expect(projectParams).toEqual(["-1", "-1"]);
  });

  it("searches every accessible project when projectSlug is all", async () => {
    // Other tools take lowercase `all` for every project, so agents pass it
    // here too. Looking it up as a project slug returns a 404.
    const projectParams: (string | null)[] = [];
    mswServer.use(
      http.get("https://sentry.io/api/0/projects/test-org/all/", () =>
        HttpResponse.json(
          { detail: "Project does not exist" },
          { status: 404 },
        ),
      ),
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          projectParams.push(new URL(request.url).searchParams.get("project"));
          return HttpResponse.json({ data: [] });
        },
      ),
    );

    await runSearch({ query: "level:error", projectSlug: "all" });

    expect(projectParams).toEqual(["-1"]);
  });

  it("returns aggregate rows without a follow-up when no issue is grouped", async () => {
    mswServer.use(
      http.get("https://sentry.io/api/0/organizations/test-org/events/", () =>
        HttpResponse.json({
          data: [
            { project: "cloudflare-mcp", "count()": 42 },
            { project: "backend", "count()": 7 },
          ],
        }),
      ),
    );

    const structuredContent = await runSearch({
      query: "level:error",
      fields: ["project", "count()"],
      sort: "-count()",
    });

    expect(structuredContent.resultType).toBe("aggregates");
    expect(structuredContent.results).toEqual([
      {
        values: { project: "cloudflare-mcp", "count()": 42 },
        links: { issueUrl: null },
      },
      {
        values: { project: "backend", "count()": 7 },
        links: { issueUrl: null },
      },
    ]);
    expect(structuredContent.presentationHint).toContain("compact table");
    expect(structuredContent.suggestedActions).toEqual([]);
  });

  it("explains an empty result in notes", async () => {
    mswServer.use(
      http.get("https://sentry.io/api/0/organizations/test-org/events/", () =>
        HttpResponse.json({ data: [] }),
      ),
    );

    const structuredContent = await runSearch({ query: "level:fatal" });

    expect(structuredContent.results).toEqual([]);
    expect(structuredContent.notes).toEqual([
      "No results found. Try being more specific or using different terms in your search.",
    ]);
    expect(structuredContent.suggestedActions).toEqual([]);
  });

  it("says to negate with ! when a search that negates with - finds nothing", async () => {
    let sentQuery: string | null = null;
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          sentQuery = new URL(request.url).searchParams.get("query");
          return HttpResponse.json({ data: [] });
        },
      ),
    );
    // Sentry reads `-level` as a key and `-"..."` as literal text.
    const query = 'level:error -level:info -"Slow request"';

    const structuredContent = await runSearch({ query });

    expect(sentQuery).toBe(query);
    expect(structuredContent.notes).toEqual([
      '**Note:** `query` negates with `-`, which Sentry search reads as part of the term: `-key:value` filters on a key named `-key`, and `-"text"` matches that literal text. Negate with `!` instead, such as `!level:info` for `-level:info` and `!message:"Slow request"` for `-"Slow request"`.',
      "No results found. Try being more specific or using different terms in your search.",
    ]);
  });
});
