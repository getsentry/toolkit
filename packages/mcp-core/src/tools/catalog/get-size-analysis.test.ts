import { mswServer } from "@sentry/mcp-server-mocks";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import {
  assertStructuredOnlyResult,
  getStructuredContent,
} from "../../test-utils/structured-content.js";
import { getServerContext } from "../../test-setup.js";
import getSizeAnalysis, {
  getSizeAnalysisOutputSchema,
} from "./get-size-analysis.js";

const SIZE_URL =
  "https://sentry.io/api/0/organizations/sentry-mcp-evals/preprodartifacts/2017110/size-analysis/";

const pendingAnalysis = {
  buildId: "2017110",
  state: "PENDING",
  appInfo: { appId: "com.example.app", name: "Example", version: "5.84.0" },
  errorMessage: null,
  downloadSize: null,
  installSize: null,
  insights: null,
  appComponents: null,
  baseBuildId: null,
  comparisons: null,
};

describe("get_size_analysis", () => {
  it("returns sizes, insights, and the stored comparison", async () => {
    mswServer.use(
      http.get(SIZE_URL, ({ request }) => {
        expect(new URL(request.url).searchParams.get("baseArtifactId")).toBe(
          "1892387",
        );
        return HttpResponse.json({
          ...pendingAnalysis,
          state: "COMPLETED",
          downloadSize: 173_300_000,
          installSize: 435_600_000,
          insights: {
            platform: "apple",
            largeImages: { totalSavings: 1_200_000, files: [] },
            duplicateFiles: null,
          },
          appComponents: [
            {
              componentType: "MAIN_ARTIFACT",
              name: "Example",
              downloadSize: 173_300_000,
              installSize: 435_600_000,
            },
          ],
          baseBuildId: "1892387",
          comparisons: [
            {
              metricsArtifactType: "MAIN_ARTIFACT",
              identifier: null,
              state: "SUCCESS",
              sizeMetricDiff: {
                headInstallSize: 435_600_000,
                headDownloadSize: 173_300_000,
                baseInstallSize: 434_300_000,
                baseDownloadSize: 172_800_000,
              },
              diffItems: [
                {
                  path: "Assets.car/hero.png",
                  type: "removed",
                  sizeDiff: -900_000,
                },
                {
                  path: "Frameworks/Bitdrift.framework",
                  type: "added",
                  sizeDiff: 2_100_000,
                },
              ],
            },
            {
              metricsArtifactType: "WATCH_ARTIFACT",
              identifier: "com.example.app.watch",
              state: "FAILED",
              sizeMetricDiff: null,
              diffItems: null,
            },
          ],
        });
      }),
    );

    const result = await getSizeAnalysis.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        buildId: "2017110",
        baseBuildId: "1892387",
        regionUrl: null,
      },
      getServerContext(),
    );

    assertStructuredOnlyResult(result);
    const content = getStructuredContent(result);
    expect(getSizeAnalysisOutputSchema.parse(content)).toEqual(content);
    expect(content).toMatchInlineSnapshot(`
      {
        "appId": "com.example.app",
        "baseBuildId": "1892387",
        "buildId": "2017110",
        "comparisons": [
          {
            "downloadDiffBytes": 500000,
            "installDiffBytes": 1300000,
            "largestChanges": [
              {
                "change": "added",
                "path": "Frameworks/Bitdrift.framework",
                "sizeDiffBytes": 2100000,
              },
              {
                "change": "removed",
                "path": "Assets.car/hero.png",
                "sizeDiffBytes": -900000,
              },
            ],
            "name": null,
            "state": "SUCCESS",
            "totalChanges": 2,
            "type": "MAIN_ARTIFACT",
          },
          {
            "downloadDiffBytes": null,
            "installDiffBytes": null,
            "largestChanges": [],
            "name": "com.example.app.watch",
            "state": "FAILED",
            "totalChanges": null,
            "type": "WATCH_ARTIFACT",
          },
        ],
        "components": [
          {
            "downloadSizeBytes": 173300000,
            "installSizeBytes": 435600000,
            "name": "Example",
            "type": "MAIN_ARTIFACT",
          },
        ],
        "downloadSizeBytes": 173300000,
        "errorMessage": null,
        "insights": [
          {
            "potentialSavingsBytes": 1200000,
            "type": "largeImages",
          },
        ],
        "installSizeBytes": 435600000,
        "state": "COMPLETED",
        "version": "5.84.0",
      }
    `);
  });

  it("returns the state when the analysis has not finished", async () => {
    mswServer.use(http.get(SIZE_URL, () => HttpResponse.json(pendingAnalysis)));

    const result = await getSizeAnalysis.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        buildId: "2017110",
        baseBuildId: null,
        regionUrl: null,
      },
      getServerContext(),
    );

    expect(getStructuredContent(result)).toMatchObject({
      state: "PENDING",
      downloadSizeBytes: null,
      comparisons: [],
    });
  });
});
