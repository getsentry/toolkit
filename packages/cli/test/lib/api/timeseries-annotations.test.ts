/**
 * Tests for the timeseries annotation list request.
 *
 * The client GETs the organization list, does not invent rows, and returns
 * the server row.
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
  rarityScore: 0.5,
  rarityWindowDays: 90,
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

const ANNOTATION_CURSOR = "2026-12-01T15:20:00.000000Z,42";
const RELEASE_CURSOR = "2026-12-01T16:10:00.000000Z,901";

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.toString();
  }
  return input.url;
}

function captureRequest(
  body: unknown,
  nextCursor?: string,
): {
  urls: () => string[];
} {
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

  test("GETs the org list and does not add a release row", async () => {
    const captured = captureRequest({ data: [STORED, RELEASE] });

    const result = await listTimeseriesAnnotations("test-org", {
      limit: 25,
      statsPeriod: "90d",
    });

    const url = new URL(captured.urls()[0] ?? "");
    expect(url.pathname).toContain(
      "/api/0/organizations/test-org/timeseries-annotations/",
    );
    expect(url.searchParams.get("statsPeriod")).toBe("90d");
    expect(url.searchParams.get("pageSize")).toBe("25");
    expect(url.searchParams.has("per_page")).toBe(false);
    expect(url.searchParams.has("annotationCursor")).toBe(false);
    expect(url.searchParams.has("releaseCursor")).toBe(false);
    expect(url.searchParams.has("sort")).toBe(false);
    expect(url.searchParams.has("pin")).toBe(false);
    expect(url.searchParams.has("annotationType")).toBe(false);
    expect(url.searchParams.has("project")).toBe(false);
    expect(result.nextCursor).toBeUndefined();
    expect(result.data).toEqual([STORED, RELEASE]);
    expect(result.data[0]).toHaveProperty("rarityScore", 0.5);
    expect(result.data[0]).toHaveProperty("severity", "high");
    expect(result.data[0]).toHaveProperty("scope", "errors");
  });

  test("sends project, repeated filters, an absolute window, and the next cursor", async () => {
    const page = Array.from({ length: 25 }, () => RELEASE);
    const captured = captureRequest({
      data: page,
      annotationCursor: ANNOTATION_CURSOR,
      releaseCursor: RELEASE_CURSOR,
    });

    const result = await listTimeseriesAnnotations("test-org", {
      limit: 25,
      project: "frontend",
      environment: ["prod", "canary"],
      scope: ["spans"],
      annotationType: ["inbound_filter_change"],
      severity: ["high"],
      start: "2026-03-01T00:00:00.000Z",
      end: "2026-03-08T00:00:00.000Z",
    });

    const url = new URL(captured.urls()[0] ?? "");
    expect(url.searchParams.get("project")).toBe("frontend");
    expect(url.searchParams.getAll("environment")).toEqual(["prod", "canary"]);
    expect(url.searchParams.getAll("scope")).toEqual(["spans"]);
    expect(url.searchParams.getAll("annotationType")).toEqual([
      "inbound_filter_change",
    ]);
    expect(url.searchParams.getAll("severity")).toEqual(["high"]);
    expect(url.searchParams.get("start")).toBe("2026-03-01T00:00:00.000Z");
    expect(url.searchParams.get("end")).toBe("2026-03-08T00:00:00.000Z");
    expect(url.searchParams.get("pageSize")).toBe("25");
    expect(url.searchParams.has("statsPeriod")).toBe(false);
    expect(url.searchParams.has("per_page")).toBe(false);
    expect(result.nextCursor).toBeDefined();
    expect(result.data).toEqual(page);

    const resumed = captureRequest({ data: [] });
    await listTimeseriesAnnotations("test-org", {
      limit: 25,
      cursor: result.nextCursor,
      project: "frontend",
    });
    const next = new URL(resumed.urls()[0] ?? "");
    expect(next.searchParams.get("pageSize")).toBe("25");
    expect(next.searchParams.get("annotationCursor")).toBe(ANNOTATION_CURSOR);
    expect(next.searchParams.get("releaseCursor")).toBe(RELEASE_CURSOR);
    expect(next.searchParams.has("cursor")).toBe(false);
    expect(next.searchParams.has("per_page")).toBe(false);
  });

  test("sends sort and pin again with the source cursors", async () => {
    const captured = captureRequest({
      data: [STORED],
      annotationCursor: ANNOTATION_CURSOR,
      releaseCursor: RELEASE_CURSOR,
    });

    const result = await listTimeseriesAnnotations("test-org", {
      limit: 1,
      sort: "-timestamp",
      pin: true,
    });
    const first = new URL(captured.urls()[0] ?? "");
    expect(first.searchParams.get("sort")).toBe("-timestamp");
    expect(first.searchParams.get("pin")).toBe("pinned");
    expect(first.searchParams.has("kind")).toBe(false);

    const resumed = captureRequest({ data: [] });
    await listTimeseriesAnnotations("test-org", {
      limit: 1,
      cursor: result.nextCursor,
      sort: "annotationType",
      pin: true,
    });
    const next = new URL(resumed.urls()[0] ?? "");
    expect(next.searchParams.get("sort")).toBe("annotationType");
    expect(next.searchParams.get("pin")).toBe("pinned");
    expect(next.searchParams.get("annotationCursor")).toBe(ANNOTATION_CURSOR);
    expect(next.searchParams.get("releaseCursor")).toBe(RELEASE_CURSOR);
    expect(next.searchParams.has("kind")).toBe(false);
  });

  test("omits a source cursor once that source is finished", async () => {
    const captured = captureRequest({
      data: [STORED],
      releaseCursor: RELEASE_CURSOR,
    });

    const result = await listTimeseriesAnnotations("test-org", { limit: 1 });
    expect(captured.urls()).toHaveLength(1);
    expect(result.data).toEqual([STORED]);

    const resumed = captureRequest({ data: [] });
    await listTimeseriesAnnotations("test-org", {
      limit: 1,
      cursor: result.nextCursor,
    });
    const next = new URL(resumed.urls()[0] ?? "");
    expect(next.searchParams.get("releaseCursor")).toBe(RELEASE_CURSOR);
    expect(next.searchParams.has("annotationCursor")).toBe(false);
    expect(next.searchParams.get("pageSize")).toBe("1");
  });

  test("follows a Link cursor with per_page when the body is a list", async () => {
    const urls: string[] = [];
    globalThis.fetch = mockFetch(async (input: RequestInfo | URL) => {
      const url = requestUrl(input);
      urls.push(url);
      const parsed = new URL(url);
      if (parsed.searchParams.has("cursor")) {
        return new Response(JSON.stringify([RELEASE]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify([STORED]), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          Link: `<https://sentry.io/api/0/next/>; rel="next"; results="true"; cursor="1:1:0"`,
        },
      });
    });

    const first = await listTimeseriesAnnotations("test-org", { limit: 1 });
    expect(first.nextCursor).toBe("1:1:0");
    expect(first.data).toEqual([STORED]);
    expect(new URL(urls[0] ?? "").searchParams.get("pageSize")).toBe("1");

    const second = await listTimeseriesAnnotations("test-org", {
      limit: 1,
      cursor: first.nextCursor,
    });
    const resume = new URL(urls[1] ?? "");
    expect(resume.searchParams.get("per_page")).toBe("1");
    expect(resume.searchParams.get("cursor")).toBe("1:1:0");
    expect(resume.searchParams.has("pageSize")).toBe(false);
    expect(second.data).toEqual([RELEASE]);
  });

  test("rejects a row that is missing its id", async () => {
    captureRequest({ data: [{ title: "no id" }] });

    await expect(
      listTimeseriesAnnotations("test-org", { limit: 25 }),
    ).rejects.toBeInstanceOf(ApiError);
  });
});
