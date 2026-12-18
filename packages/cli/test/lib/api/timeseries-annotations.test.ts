/**
 * Tests for the timeseries annotation list request.
 *
 * The client calls the generated `@sentry/api` operation, sends the window and
 * filters newest first, keeps the fields the overlay shows, and reports the
 * Link cursor.
 */

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { listTimeseriesAnnotations } from "../../../src/lib/api/timeseries-annotations.js";
import { DEFAULT_SENTRY_URL } from "../../../src/lib/constants.js";
import { setAuthToken } from "../../../src/lib/db/auth.js";
import { setOrgRegion } from "../../../src/lib/db/regions.js";
import { ApiError } from "../../../src/lib/errors.js";
import { mockFetch, useTestConfigDir } from "../../helpers.js";

useTestConfigDir("timeseries-annotations-api-test-");

const STORED = {
  id: "42",
  organizationId: "1",
  projectId: "7",
  environmentId: null,
  startTimestamp: "2026-03-01T00:00:00.000Z",
  endTimestamp: "2026-03-02T00:00:00.000Z",
  intervalType: "range",
  annotationType: "inbound_filter_change",
  scope: "errors",
  severity: "high",
  pinned: false,
  title: "Dropped legacy browsers",
  description: "Inbound filter now drops legacy browsers.",
  tags: { filter: "legacy-browsers" },
  createdBy: { type: "user", id: "9" },
  createdByLabel: "Ada",
  dateAdded: "2026-03-01T00:00:00.000Z",
  dateUpdated: "2026-03-01T00:00:00.000Z",
};

const RELEASE = {
  id: "7",
  organizationId: "1",
  startTimestamp: "2026-03-03T00:00:00.000Z",
  endTimestamp: null,
  intervalType: "point",
  annotationType: "releases",
  pinned: false,
  title: "frontend@abc",
  description: "Release frontend@abc",
  dateAdded: "2026-03-03T00:00:00.000Z",
};

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") {
    return input;
  }
  return input instanceof URL ? input.toString() : input.url;
}

function captureRequest(
  body: unknown,
  nextCursor?: string,
): { urls: () => string[] } {
  const urls: string[] = [];
  globalThis.fetch = mockFetch(async (input: RequestInfo | URL) => {
    urls.push(requestUrl(input));
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (nextCursor) {
      headers["Link"] =
        `<https://sentry.io/api/0/next/>; rel="next"; results="true"; cursor="${nextCursor}"`;
    }
    return new Response(JSON.stringify(body), { status: 200, headers });
  });
  return { urls: () => urls };
}

describe("listTimeseriesAnnotations", () => {
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    setAuthToken("test-token");
    setOrgRegion("test-org", DEFAULT_SENTRY_URL);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("asks for the newest rows in the window, and keeps the shown fields", async () => {
    const captured = captureRequest([RELEASE, STORED]);

    const result = await listTimeseriesAnnotations("test-org", {
      limit: 100,
      projectId: 7,
      environment: ["prod", "canary"],
      scope: ["errors", "global"],
      statsPeriod: "90d",
    });

    const url = new URL(captured.urls()[0] ?? "");
    expect(url.pathname).toContain(
      "/api/0/organizations/test-org/timeseries-annotations/",
    );
    expect(url.searchParams.get("per_page")).toBe("100");
    expect(url.searchParams.get("sort")).toBe("-timestamp");
    expect(url.searchParams.getAll("project")).toEqual(["7"]);
    expect(url.searchParams.getAll("environment")).toEqual(["prod", "canary"]);
    expect(url.searchParams.getAll("scope")).toEqual(["errors", "global"]);
    expect(url.searchParams.get("statsPeriod")).toBe("90d");
    expect(url.searchParams.has("annotationType")).toBe(false);
    expect(result.data).toEqual([
      {
        startTimestamp: RELEASE.startTimestamp,
        annotationType: "releases",
        title: "frontend@abc",
        description: "Release frontend@abc",
      },
      {
        startTimestamp: STORED.startTimestamp,
        annotationType: "inbound_filter_change",
        title: "Dropped legacy browsers",
        description: "Inbound filter now drops legacy browsers.",
      },
    ]);
    expect(result.nextCursor).toBeUndefined();
  });

  test("reports a next cursor when more rows overlap the window", async () => {
    captureRequest([STORED], "1:1:0");
    const page = await listTimeseriesAnnotations("test-org", { limit: 1 });
    expect(page.nextCursor).toBe("1:1:0");
  });

  test("rejects a row that is missing its title", async () => {
    captureRequest([{ ...STORED, title: undefined }]);
    await expect(
      listTimeseriesAnnotations("test-org", { limit: 25 }),
    ).rejects.toBeInstanceOf(ApiError);
  });
});
