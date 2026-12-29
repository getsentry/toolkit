import { mswServer } from "@sentry/mcp-server-mocks";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import {
  assertStructuredOnlyResult,
  getStructuredContent,
} from "../../test-utils/structured-content.js";
import { getServerContext } from "../../test-setup.js";
import findMobileBuilds, {
  findMobileBuildsOutputSchema,
} from "./find-mobile-builds.js";

const analyzedBuild = {
  id: "2017110",
  project_slug: "ios-app",
  app_info: {
    app_id: "com.example.app",
    version: "5.84.0",
    build_configuration: "Release",
    date_added: "2026-12-18T21:40:00Z",
  },
  size_info: {
    state: 2,
    size_metrics: [
      {
        metrics_artifact_type: 0,
        install_size_bytes: 435_600_000,
        download_size_bytes: 173_300_000,
      },
    ],
  },
};

describe("find_mobile_builds", () => {
  it("lists builds matching a query, with sizes once analyzed", async () => {
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/builds/",
        ({ request }) => {
          expect(Object.fromEntries(new URL(request.url).searchParams)).toEqual(
            {
              display: "size",
              per_page: "25",
              projectSlug: "ios-app",
              query: "build_version:5.84.0",
            },
          );
          return HttpResponse.json(
            [
              { ...analyzedBuild, id: "2017200", size_info: { state: 0 } },
              analyzedBuild,
            ],
            {
              headers: {
                Link: '<https://sentry.io/api/0/organizations/sentry-mcp-evals/builds/?cursor=0:25:0>; rel="next"; results="true"; cursor="0:25:0"',
              },
            },
          );
        },
      ),
    );

    const result = await findMobileBuilds.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        regionUrl: null,
        projectSlug: "ios-app",
        query: "build_version:5.84.0",
        cursor: null,
      },
      getServerContext(),
    );

    assertStructuredOnlyResult(result);
    const content = getStructuredContent(result);
    expect(findMobileBuildsOutputSchema.parse(content)).toEqual(content);
    expect(content).toMatchInlineSnapshot(`
      {
        "builds": [
          {
            "appId": "com.example.app",
            "buildConfiguration": "Release",
            "buildId": "2017200",
            "dateAdded": "2026-12-18T21:40:00Z",
            "downloadSizeBytes": null,
            "installSizeBytes": null,
            "project": "ios-app",
            "sizeState": "PENDING",
            "version": "5.84.0",
          },
          {
            "appId": "com.example.app",
            "buildConfiguration": "Release",
            "buildId": "2017110",
            "dateAdded": "2026-12-18T21:40:00Z",
            "downloadSizeBytes": 173300000,
            "installSizeBytes": 435600000,
            "project": "ios-app",
            "sizeState": "COMPLETED",
            "version": "5.84.0",
          },
        ],
        "nextCursor": "0:25:0",
      }
    `);
  });

  it("searches every accessible project when none is given", async () => {
    let project: string | null = null;
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/builds/",
        ({ request }) => {
          project = new URL(request.url).searchParams.get("project");
          return HttpResponse.json([]);
        },
      ),
    );

    await findMobileBuilds.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        regionUrl: null,
        projectSlug: null,
        query: null,
        cursor: null,
      },
      getServerContext(),
    );

    expect(project).toBe("-1");
  });
});
