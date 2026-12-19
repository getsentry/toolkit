import { issueFixture, mswServer } from "@sentry/mcp-server-mocks";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { SentryApiService } from "../api-client/index";
import { decodeCursor, encodeCursor } from "./cursor";
import {
  checkForEvents,
  getEventSource,
  InvalidCursorError,
  listEventDescriptors,
} from "./sources";

const api = new SentryApiService({ accessToken: "test-token" });
const feedback = getEventSource("feedback.created")!;
const newIssue = getEventSource("issue.created")!;
const now = new Date("2026-12-18T18:00:00.000Z");

function feedbackIssue(id: string, firstSeen: string, message = "It broke") {
  return {
    ...issueFixture,
    id,
    shortId: `WEB-${id}`,
    title: `User Feedback: ${message}`,
    firstSeen,
    permalink: `https://sentry.io/issues/${id}/`,
    issueCategory: "feedback",
    metadata: { value: message },
  };
}

function cursorAt(iso: string, ids: string[] = []) {
  return encodeCursor({
    watermark: new Date(iso),
    deliveredAtWatermark: ids,
  });
}

/** Serves `issues` for the org's issue search and records each request URL. */
function serveIssues(issues: unknown[]) {
  const urls: URL[] = [];
  mswServer.use(
    http.get("*/api/0/organizations/acme/issues/", ({ request }) => {
      urls.push(new URL(request.url));
      return HttpResponse.json(issues);
    }),
  );
  return urls;
}

describe("listEventDescriptors", () => {
  it("lists both event types with poll and push delivery", () => {
    const descriptors = listEventDescriptors();
    expect(
      descriptors.map(({ name, delivery }) => ({ name, delivery })),
    ).toEqual([
      { name: "feedback.created", delivery: ["poll", "push"] },
      { name: "issue.created", delivery: ["poll", "push"] },
    ]);
    expect(descriptors[0]?.inputSchema).toMatchObject({
      type: "object",
      required: ["organizationSlug"],
      properties: {
        organizationSlug: { type: "string" },
        projectSlug: { type: "string" },
        release: { type: "string" },
        environment: { type: "string" },
      },
    });
  });
});

describe("checkForEvents", () => {
  it("starts from now for a null cursor without searching", async () => {
    const urls = serveIssues([]);
    const result = await checkForEvents(
      api,
      feedback,
      { organizationSlug: "acme" },
      { cursor: null, now },
    );
    expect(result).toMatchObject({
      events: [],
      truncated: false,
      hasMore: false,
    });
    expect(decodeCursor(result.cursor!)).toEqual({
      watermark: now,
      deliveredAtWatermark: [],
    });
    expect(urls).toEqual([]);
  });

  it("searches feedback for the release after the watermark", async () => {
    const urls = serveIssues([]);
    await checkForEvents(
      api,
      feedback,
      {
        organizationSlug: "acme",
        projectId: "42",
        release: "demo@1.0.0",
        environment: "production",
      },
      { cursor: cursorAt("2026-12-18T17:59:00.000Z"), now },
    );
    expect(urls).toHaveLength(1);
    const params = urls[0]!.searchParams;
    expect(params.get("query")).toBe(
      'issue.category:feedback is:unresolved release:"demo@1.0.0" environment:"production" firstSeen:>=2026-12-18T17:59:00.000Z',
    );
    expect(params.get("sort")).toBe("new");
    expect(params.get("project")).toBe("42");
    expect(params.get("statsPeriod")).toBe("2h");
  });

  it("filters new issues by the release they were first seen in", async () => {
    const urls = serveIssues([]);
    await checkForEvents(
      api,
      newIssue,
      { organizationSlug: "acme", release: "demo@1.0.0" },
      { cursor: cursorAt("2026-12-18T17:59:00.000Z"), now },
    );
    expect(urls[0]!.searchParams.get("query")).toBe(
      'issue.category:error is:unresolved firstRelease:"demo@1.0.0" firstSeen:>=2026-12-18T17:59:00.000Z',
    );
  });

  it("delivers new issues oldest first with a cursor after each", async () => {
    serveIssues([
      feedbackIssue("3", "2026-12-18T17:59:30.000000Z", "Newest"),
      feedbackIssue("2", "2026-12-18T17:59:10.000000Z", "Middle"),
      feedbackIssue("1", "2026-12-18T17:59:10.000000Z", "Oldest"),
    ]);
    const result = await checkForEvents(
      api,
      feedback,
      { organizationSlug: "acme", release: "demo@1.0.0" },
      { cursor: cursorAt("2026-12-18T17:59:00.000Z"), now },
    );

    expect(result.events.map((event) => event.eventId)).toEqual([
      "1",
      "2",
      "3",
    ]);
    expect(result.events[0]).toMatchObject({
      name: "feedback.created",
      timestamp: "2026-12-18T17:59:10.000Z",
      data: {
        issueId: "1",
        shortId: "WEB-1",
        organizationSlug: "acme",
        release: "demo@1.0.0",
        url: "https://sentry.io/issues/1/",
        message: "Oldest",
      },
    });
    expect(decodeCursor(result.events[1]!.cursor!)).toEqual({
      watermark: new Date("2026-12-18T17:59:10.000Z"),
      deliveredAtWatermark: ["1", "2"],
    });
    expect(result.cursor).toBe(result.events[2]!.cursor);
    expect(result).toMatchObject({ truncated: false, hasMore: false });
  });

  it("skips issues already delivered at the watermark", async () => {
    serveIssues([
      feedbackIssue("2", "2026-12-18T17:59:10.000Z"),
      feedbackIssue("1", "2026-12-18T17:59:10.000Z"),
    ]);
    const result = await checkForEvents(
      api,
      feedback,
      { organizationSlug: "acme" },
      { cursor: cursorAt("2026-12-18T17:59:10.000Z", ["1"]), now },
    );
    expect(result.events.map((event) => event.eventId)).toEqual(["2"]);
  });

  it("caps a batch at maxEvents and reports more", async () => {
    serveIssues([
      feedbackIssue("3", "2026-12-18T17:59:30.000Z"),
      feedbackIssue("2", "2026-12-18T17:59:20.000Z"),
      feedbackIssue("1", "2026-12-18T17:59:10.000Z"),
    ]);
    const result = await checkForEvents(
      api,
      feedback,
      { organizationSlug: "acme" },
      { cursor: cursorAt("2026-12-18T17:59:00.000Z"), maxEvents: 2, now },
    );
    expect(result.events.map((event) => event.eventId)).toEqual(["1", "2"]);
    expect(result.hasMore).toBe(true);
    expect(decodeCursor(result.cursor!)?.watermark).toEqual(
      new Date("2026-12-18T17:59:20.000Z"),
    );
  });

  it("cuts long messages to a preview", async () => {
    serveIssues([
      feedbackIssue("1", "2026-12-18T17:59:10.000Z", "x".repeat(600)),
    ]);
    const result = await checkForEvents(
      api,
      feedback,
      { organizationSlug: "acme" },
      { cursor: cursorAt("2026-12-18T17:59:00.000Z"), now },
    );
    const message = result.events[0]!.data["message"] as string;
    expect(message).toHaveLength(500);
    expect(message.endsWith("…")).toBe(true);
  });

  it("moves a quiet watermark up to just behind now", async () => {
    serveIssues([]);
    const result = await checkForEvents(
      api,
      feedback,
      { organizationSlug: "acme" },
      { cursor: cursorAt("2026-12-18T17:00:00.000Z"), now },
    );
    expect(decodeCursor(result.cursor!)).toEqual({
      watermark: new Date("2026-12-18T17:58:00.000Z"),
      deliveredAtWatermark: [],
    });
  });

  it("reports a gap when maxAgeMs is past the cursor", async () => {
    const urls = serveIssues([]);
    const result = await checkForEvents(
      api,
      feedback,
      { organizationSlug: "acme" },
      { cursor: cursorAt("2026-12-18T12:00:00.000Z"), maxAgeMs: 60_000, now },
    );
    expect(result.truncated).toBe(true);
    expect(urls[0]!.searchParams.get("query")).toContain(
      "firstSeen:>=2026-12-18T17:59:00.000Z",
    );
  });

  it("rejects a cursor it did not issue", async () => {
    await expect(
      checkForEvents(
        api,
        feedback,
        { organizationSlug: "acme" },
        { cursor: "not-a-cursor", now },
      ),
    ).rejects.toBeInstanceOf(InvalidCursorError);
  });
});
