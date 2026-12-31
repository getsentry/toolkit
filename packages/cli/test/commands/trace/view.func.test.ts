/**
 * Trace View Command Func Tests
 *
 * Tests for the viewCommand func() body and formatTraceView
 * in src/commands/trace/view.ts.
 *
 * Uses spyOn to mock api-client and resolve-target to test
 * the func() body without real HTTP calls or database access.
 */

import { ArgumentParseError } from "@stricli/core";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
  type MockInstance,
} from "vitest";
import {
  flattenSpanTree,
  formatTraceView,
  viewCommand,
} from "../../../src/commands/trace/view.js";

vi.mock("../../../src/lib/api-client.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/api-client.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as apiClient from "../../../src/lib/api-client.js";

vi.mock("../../../src/lib/browser.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/browser.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as browser from "../../../src/lib/browser.js";
import { DEFAULT_SENTRY_URL } from "../../../src/lib/constants.js";
import { setOrgRegion } from "../../../src/lib/db/regions.js";
import {
  ApiError,
  ContextError,
  ResolutionError,
  ValidationError,
} from "../../../src/lib/errors.js";

vi.mock("../../../src/lib/resolve-target.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/resolve-target.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as resolveTarget from "../../../src/lib/resolve-target.js";
import { logger } from "../../../src/lib/logger.js";
import type { TraceSpan } from "../../../src/types/sentry.js";
import { loadCommand, issueProject } from "../../helpers.js";
import type { ReplayListItem } from "../../../src/types/replay.js";
import type { Writer } from "../../../src/types/index.js";

// ============================================================================
// formatTraceView
// ============================================================================

/** A replay list row; trace view reads only its `id`. */
function makeReplay(id: string): ReplayListItem {
  return {
    id,
    count_errors: 0,
    count_segments: 1,
    duration: 1,
    error_ids: [],
    info_ids: [],
    started_at: "2025-01-30T14:32:15+00:00",
    tags: {},
    project_id: "42",
    trace_ids: [],
    urls: [],
    user: { display_name: "Test User" },
    warning_ids: [],
    releases: [],
  };
}

describe("formatTraceView", () => {
  const mockSummary = {
    traceId: "abc123",
    duration: 245,
    spanCount: 1,
    errorCount: 0,
    projects: ["test-project"],
    startTimestamp: 1_700_000_000,
  };

  test("formats summary and span tree lines", () => {
    const result = formatTraceView({
      summary: mockSummary,
      spans: [],
      spanTreeLines: ["  └─ GET /api/users [245ms]"],
    });

    expect(result).toContain("abc123");
    expect(result).toContain("GET /api/users");
  });

  test("returns only summary when spanTreeLines is undefined", () => {
    const result = formatTraceView({
      summary: mockSummary,
      spans: [],
    });

    expect(result).toContain("abc123");
    expect(result).not.toContain("└─");
  });

  test("returns only summary when spanTreeLines is empty", () => {
    const result = formatTraceView({
      summary: mockSummary,
      spans: [],
      spanTreeLines: [],
    });

    expect(result).toContain("abc123");
    expect(result).not.toContain("└─");
  });
});

// ============================================================================
// viewCommand.func()
// ============================================================================

describe("viewCommand.func", () => {
  let getDetailedTraceSpy: MockInstance<(typeof apiClient)["getDetailedTrace"]>;
  let findTraceReplaySpy: MockInstance<(typeof apiClient)["findTraceReplay"]>;
  let fetchMultiSpanDetailsSpy: MockInstance<
    (typeof apiClient)["fetchMultiSpanDetails"]
  >;
  let getIssueByShortIdSpy: MockInstance<
    (typeof apiClient)["getIssueByShortId"]
  >;
  let getLatestEventSpy: MockInstance<(typeof apiClient)["getLatestEvent"]>;
  let getProjectSpy: MockInstance<(typeof apiClient)["getProject"]>;
  let findProjectsBySlugSpy: MockInstance<
    (typeof apiClient)["findProjectsBySlug"]
  >;
  let resolveOrgAndProjectSpy: MockInstance<
    (typeof resolveTarget)["resolveOrgAndProject"]
  >;
  let resolveOrgSpy: MockInstance<(typeof resolveTarget)["resolveOrg"]>;
  let openInBrowserSpy: MockInstance<(typeof browser)["openInBrowser"]>;

  const sampleSpans: TraceSpan[] = [
    {
      span_id: "span-root-001",
      op: "http.server",
      description: "GET /api/users",
      transaction: "GET /api/users",
      "transaction.op": "http.server",
      start_timestamp: 1_706_621_535.0,
      end_timestamp: 1_706_621_535.245,
      project_slug: "test-project",
      event_id: "evt001",
      children: [
        {
          span_id: "span-child-001",
          op: "db.query",
          description: "SELECT * FROM users",
          start_timestamp: 1_706_621_535.01,
          end_timestamp: 1_706_621_535.08,
          project_slug: "test-project",
          children: [],
        },
      ],
    },
  ];

  const attributeSpans: TraceSpan[] = [
    {
      span_id: "root",
      op: "http.server",
      start_timestamp: 1,
      end_timestamp: 2,
      project_slug: "test-project",
      additional_attributes: { "http.method": "GET", unused: "root value" },
      children: [
        {
          span_id: "child",
          op: "http.client",
          start_timestamp: 1.1,
          end_timestamp: 1.9,
          additional_attributes: {
            "http.method": "POST",
            unused: "child value",
          },
          children: [
            {
              span_id: "grandchild",
              start_timestamp: 1.2,
              end_timestamp: 1.8,
              additional_attributes: { "http.method": "PUT" },
              children: [],
            },
          ],
        },
      ],
    },
  ];

  function createMockContext() {
    const stdoutWrite = vi.fn<Writer["write"]>(() => true);
    return {
      context: {
        stdout: { write: stdoutWrite, isTTY: true },
        stderr: { write: vi.fn<Writer["write"]>(() => true) },
        cwd: "/tmp",
      },
      stdoutWrite,
    };
  }

  async function renderTraceJson(
    fields: string,
    spans: TraceSpan[] = attributeSpans,
  ): Promise<unknown> {
    getDetailedTraceSpy.mockResolvedValue(spans);
    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(
      context,
      { json: true, web: false, spans: 100, fields },
      "test-org/test-project",
      "aaaa1111bbbb2222cccc3333dddd4444",
    );
    return JSON.parse(stdoutWrite.mock.calls.map((call) => call[0]).join(""));
  }

  beforeEach(async () => {
    getDetailedTraceSpy = vi.spyOn(apiClient, "getDetailedTrace");
    findTraceReplaySpy = vi
      .spyOn(apiClient, "findTraceReplay")
      .mockResolvedValue(undefined);
    fetchMultiSpanDetailsSpy = vi
      .spyOn(apiClient, "fetchMultiSpanDetails")
      .mockResolvedValue(new Map());
    getIssueByShortIdSpy = vi.spyOn(apiClient, "getIssueByShortId");
    getLatestEventSpy = vi.spyOn(apiClient, "getLatestEvent");
    getProjectSpy = vi.spyOn(apiClient, "getProject");
    findProjectsBySlugSpy = vi.spyOn(apiClient, "findProjectsBySlug");
    resolveOrgAndProjectSpy = vi.spyOn(resolveTarget, "resolveOrgAndProject");
    resolveOrgSpy = vi.spyOn(resolveTarget, "resolveOrg");
    openInBrowserSpy = vi.spyOn(browser, "openInBrowser");
    setOrgRegion("test-org", DEFAULT_SENTRY_URL);
    setOrgRegion("my-org", DEFAULT_SENTRY_URL);

    // Mock getProject for explicit org/project/trace-id targets
    getProjectSpy.mockResolvedValue({
      id: "42",
      slug: "test-project",
      name: "Test Project",
    });
  });

  afterEach(() => {
    getDetailedTraceSpy.mockRestore();
    findTraceReplaySpy.mockRestore();
    fetchMultiSpanDetailsSpy.mockRestore();
    getIssueByShortIdSpy.mockRestore();
    getLatestEventSpy.mockRestore();
    getProjectSpy.mockRestore();
    findProjectsBySlugSpy.mockRestore();
    resolveOrgAndProjectSpy.mockRestore();
    resolveOrgSpy.mockRestore();
    openInBrowserSpy.mockRestore();
  });

  test("outputs JSON with summary and spans when --json flag is set", async () => {
    getDetailedTraceSpy.mockResolvedValue(sampleSpans);

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(
      context,
      { json: true, web: false, spans: 100 },
      "test-org/test-project",
      "aaaa1111bbbb2222cccc3333dddd4444",
    );

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    const parsed = JSON.parse(output);
    expect(parsed).toHaveProperty("traceId");
    expect(parsed).toHaveProperty("spans");
    expect(parsed.traceId).toBe("aaaa1111bbbb2222cccc3333dddd4444");
    expect(parsed.spans).toHaveLength(1);
    expect(parsed.spans).toEqual(sampleSpans);
  });

  test("--fields returns requested attributes throughout the tree with explicit summary fields", async () => {
    const output = await renderTraceJson("traceId,http.method");

    expect(getDetailedTraceSpy).toHaveBeenCalledWith(
      "test-org",
      "aaaa1111bbbb2222cccc3333dddd4444",
      { additionalAttributes: ["http.method"] },
    );
    expect(output).toEqual({
      traceId: "aaaa1111bbbb2222cccc3333dddd4444",
      spans: [
        {
          span_id: "root",
          additional_attributes: { "http.method": "GET" },
          children: [
            {
              span_id: "child",
              additional_attributes: { "http.method": "POST" },
              children: [
                {
                  span_id: "grandchild",
                  additional_attributes: { "http.method": "PUT" },
                  children: [],
                },
              ],
            },
          ],
        },
      ],
    });
  });

  test("--fields retains ancestors when only a child has the requested attribute", async () => {
    const spans: TraceSpan[] = [
      {
        span_id: "root",
        start_timestamp: 1,
        children: [
          {
            span_id: "child",
            start_timestamp: 2,
            additional_attributes: { "http.method": "GET" },
            children: [],
          },
        ],
      },
    ];

    expect(await renderTraceJson("http.method", spans)).toEqual({
      spans: [
        {
          span_id: "root",
          children: [
            {
              span_id: "child",
              additional_attributes: { "http.method": "GET" },
              children: [],
            },
          ],
        },
      ],
    });
  });

  test("--fields preserves falsey attributes and tolerates attributes absent from the trace", async () => {
    const attributes = {
      "http.method": "",
      retries: 0,
      optional: null,
      cached: false,
    };
    const spans: TraceSpan[] = [
      {
        span_id: "root",
        start_timestamp: 1,
        additional_attributes: attributes,
      },
    ];

    expect(
      await renderTraceJson(
        "http.method,retries,optional,cached,missing",
        spans,
      ),
    ).toEqual({
      spans: [{ span_id: "root", additional_attributes: attributes }],
    });
  });

  test.each(["spans,http.method", "http.method,spans"])(
    "--fields %s keeps the complete tree and still requests the attribute",
    async (fields) => {
      expect(await renderTraceJson(fields)).toEqual({ spans: attributeSpans });
      expect(getDetailedTraceSpy).toHaveBeenCalledWith(
        "test-org",
        "aaaa1111bbbb2222cccc3333dddd4444",
        { additionalAttributes: ["http.method"] },
      );
    },
  );

  test.each([
    {
      fields: "spans.span_id",
      additionalAttributes: undefined,
      expected: { spans: [{ span_id: "root" }] },
    },
    {
      fields: "spans.additional_attributes.http.method",
      additionalAttributes: ["http.method"],
      expected: {
        spans: [{ additional_attributes: { "http.method": "GET" } }],
      },
    },
    {
      fields: "spans.children.additional_attributes.http.method",
      additionalAttributes: ["http.method"],
      expected: {
        spans: [
          { children: [{ additional_attributes: { "http.method": "POST" } }] },
        ],
      },
    },
  ])(
    "--fields $fields projects only the explicit structural path",
    async ({ fields, additionalAttributes, expected }) => {
      expect(await renderTraceJson(fields)).toEqual(expected);
      expect(getDetailedTraceSpy).toHaveBeenCalledWith(
        "test-org",
        "aaaa1111bbbb2222cccc3333dddd4444",
        { additionalAttributes },
      );
    },
  );

  test("--fields combines explicit root fields and recursive attributes on the same nodes", async () => {
    expect(await renderTraceJson("spans.op,http.method")).toEqual({
      spans: [
        {
          span_id: "root",
          op: "http.server",
          additional_attributes: { "http.method": "GET" },
          children: [
            {
              span_id: "child",
              additional_attributes: { "http.method": "POST" },
              children: [
                {
                  span_id: "grandchild",
                  additional_attributes: { "http.method": "PUT" },
                  children: [],
                },
              ],
            },
          ],
        },
      ],
    });
  });

  test("--fields selects nested detail attributes without forwarding the JSON path", async () => {
    fetchMultiSpanDetailsSpy.mockResolvedValue(
      new Map([
        [
          "root",
          {
            itemId: "root",
            timestamp: "2024-01-30T13:32:15Z",
            attributes: [
              { name: "http.method", type: "str", value: "GET" },
              { name: "http.url", type: "str", value: "https://example.com" },
            ],
            meta: {},
            links: null,
          },
        ],
      ]),
    );

    expect(await renderTraceJson("spans.data.http.method")).toEqual({
      spans: [{ data: { "http.method": "GET" } }],
    });
    expect(getDetailedTraceSpy).toHaveBeenCalledWith(
      "test-org",
      "aaaa1111bbbb2222cccc3333dddd4444",
      { additionalAttributes: undefined },
    );
    expect(fetchMultiSpanDetailsSpy).toHaveBeenCalled();
  });

  test("--fields whole attributes dominate explicit partial selections", async () => {
    const spans: TraceSpan[] = [
      {
        span_id: "root",
        start_timestamp: 1,
        additional_attributes: { values: ["first", "second"] },
      },
    ];

    expect(
      await renderTraceJson(
        "values,spans.additional_attributes.values.0",
        spans,
      ),
    ).toEqual({
      spans: [
        {
          span_id: "root",
          additional_attributes: { values: ["first", "second"] },
        },
      ],
    });
  });

  test("--fields supports literal attribute names beginning with spans via the canonical path", async () => {
    const spans: TraceSpan[] = [
      {
        span_id: "root",
        start_timestamp: 1,
        additional_attributes: { "spans.foo": "value" },
      },
    ];

    expect(
      await renderTraceJson("spans.additional_attributes.spans.foo", spans),
    ).toEqual({ spans: [{ additional_attributes: { "spans.foo": "value" } }] });
    expect(getDetailedTraceSpy).toHaveBeenCalledWith(
      "test-org",
      "aaaa1111bbbb2222cccc3333dddd4444",
      { additionalAttributes: ["spans.foo"] },
    );
  });

  test("--fields selects the error and failed span counts", async () => {
    const spans: TraceSpan[] = [
      {
        span_id: "root",
        start_timestamp: 1,
        additional_attributes: { "span.status": "internal_error" },
        errors: [{ event_type: "error" }],
      },
    ];
    expect(await renderTraceJson("errorCount,failedSpanCount", spans)).toEqual({
      errorCount: 1,
      failedSpanCount: 1,
    });
    expect(getDetailedTraceSpy).toHaveBeenCalledWith(
      "test-org",
      "aaaa1111bbbb2222cccc3333dddd4444",
      { additionalAttributes: ["span.status"] },
    );
  });

  test("--fields summary-only selection skips the per-span detail requests", async () => {
    expect(await renderTraceJson("traceId")).toEqual({
      traceId: "aaaa1111bbbb2222cccc3333dddd4444",
    });
    expect(getDetailedTraceSpy).toHaveBeenCalledWith(
      "test-org",
      "aaaa1111bbbb2222cccc3333dddd4444",
      { additionalAttributes: undefined },
    );
    expect(fetchMultiSpanDetailsSpy).not.toHaveBeenCalled();
  });

  test("logs about ten progress lines for a large trace", async () => {
    const spans: TraceSpan[] = Array.from({ length: 200 }, (_, i) => ({
      span_id: `span-${i}`,
      start_timestamp: 1,
    }));
    fetchMultiSpanDetailsSpy.mockImplementation((all, { onProgress }) => {
      for (const index of all.keys()) {
        onProgress?.(index + 1, all.length);
      }
      return Promise.resolve(new Map());
    });
    const withTagSpy = vi.spyOn(logger, "withTag").mockReturnValue(logger);
    const infoSpy = vi.spyOn(logger, "info").mockReturnValue(undefined);
    try {
      await renderTraceJson("spans", spans);
      expect(infoSpy).toHaveBeenCalledTimes(10);
      expect(infoSpy).toHaveBeenLastCalledWith(
        "Fetching span data (200/200)...",
      );
    } finally {
      infoSpy.mockRestore();
      withTagSpy.mockRestore();
    }
  });

  test("writes human output with summary and span tree", async () => {
    getDetailedTraceSpy.mockResolvedValue(sampleSpans);

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(
      context,
      { json: false, web: false, spans: 100 },
      "test-org/test-project",
      "aaaa1111bbbb2222cccc3333dddd4444",
    );

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain("aaaa1111bbbb2222cccc3333dddd4444");
    // Explicit org/project triggers project-filtered hint
    expect(output).toContain("Filtered to project");
  });

  test("links a Sentry Local trace by the target it was read from", async () => {
    getDetailedTraceSpy.mockResolvedValue(sampleSpans);

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(
      context,
      { json: false, web: false, spans: 100 },
      "@local/aaaa1111bbbb2222cccc3333dddd4444",
    );

    expect(stdoutWrite.mock.calls.map((c) => c[0]).join("")).toMatch(
      /sentry trace view --web '?@local\/aaaa1111bbbb2222cccc3333dddd4444/,
    );
  });

  describe("linked replays", () => {
    const TRACE_ID = "aaaa1111bbbb2222cccc3333dddd4444";
    const REPLAY_ID = "63f8ece8e1d24177bfedcec2bf391ee3";

    async function renderHuman(): Promise<string> {
      getDetailedTraceSpy.mockResolvedValue(sampleSpans);
      const { context, stdoutWrite } = createMockContext();
      const func = await loadCommand(viewCommand);
      await func.call(
        context,
        { json: false, web: false, spans: 100 },
        "test-org/",
        TRACE_ID,
      );
      return stdoutWrite.mock.calls.map((c) => c[0]).join("");
    }

    test("shows the stored replay ID without a hint", async () => {
      findTraceReplaySpy.mockResolvedValue(makeReplay(REPLAY_ID));

      const output = await renderHuman();

      expect(findTraceReplaySpy).toHaveBeenCalledWith("test-org", TRACE_ID);
      expect(output).toMatch(new RegExp(`Replay ID\\s*│\\s*${REPLAY_ID}`));
      expect(output).not.toContain("sentry replay view");
    });

    test("shows none when no replay is stored", async () => {
      const output = await renderHuman();

      expect(output).toMatch(/Replay ID\s*│\s*none/);
    });

    test("omits the row when the replay lookup fails", async () => {
      findTraceReplaySpy.mockRejectedValue(
        new ApiError("Forbidden", 403, "Forbidden"),
      );

      const output = await renderHuman();

      expect(output).toContain(TRACE_ID);
      expect(output).not.toMatch(/Replay ID\s*│/);
    });

    async function renderJson(
      fields?: string,
    ): Promise<Record<string, unknown>> {
      getDetailedTraceSpy.mockResolvedValue(sampleSpans);
      const { context, stdoutWrite } = createMockContext();
      const func = await loadCommand(viewCommand);
      await func.call(
        context,
        { json: true, web: false, spans: 100, fields },
        "test-org/",
        TRACE_ID,
      );
      return JSON.parse(stdoutWrite.mock.calls.map((c) => c[0]).join(""));
    }

    test("sets replayId to null in JSON when no replay is stored", async () => {
      const output = await renderJson();

      expect(output).toHaveProperty("replayId", null);
    });

    test("omits replayId from JSON when the lookup fails", async () => {
      findTraceReplaySpy.mockRejectedValue(
        new ApiError("Forbidden", 403, "Forbidden"),
      );

      const output = await renderJson();

      expect(output).not.toHaveProperty("replayId");
    });

    test("selects replayId with --fields", async () => {
      findTraceReplaySpy.mockResolvedValue(makeReplay(REPLAY_ID));

      expect(await renderJson("replayId")).toEqual({ replayId: REPLAY_ID });
      expect(getDetailedTraceSpy).toHaveBeenCalledWith("test-org", TRACE_ID, {
        additionalAttributes: undefined,
      });
    });
  });

  test("throws ResolutionError when no spans found", async () => {
    getDetailedTraceSpy.mockResolvedValue([]);

    const { context } = createMockContext();
    const func = await loadCommand(viewCommand);

    await expect(
      func.call(
        context,
        { json: false, web: false, spans: 100 },
        "test-org/test-project",
        "00000000000000000000000000000000",
      ),
    ).rejects.toThrow(ResolutionError);
  });

  test("error message contains trace ID when not found", async () => {
    getDetailedTraceSpy.mockResolvedValue([]);

    const { context } = createMockContext();
    const func = await loadCommand(viewCommand);

    try {
      await func.call(
        context,
        { json: false, web: false, spans: 100 },
        "test-org/test-project",
        "deadbeef12345678deadbeef12345678",
      );
      expect.unreachable("Should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(ResolutionError);
      expect((error as ResolutionError).message).toContain(
        "deadbeef12345678deadbeef12345678",
      );
    }
  });

  test("opens browser when --web flag is set", async () => {
    openInBrowserSpy.mockResolvedValue(undefined);

    const { context } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(
      context,
      { json: false, web: true, spans: 100 },
      "test-org/test-project",
      "aaaa1111bbbb2222cccc3333dddd4444",
    );

    expect(openInBrowserSpy).toHaveBeenCalled();
    // Should NOT call getDetailedTrace when using --web
    expect(getDetailedTraceSpy).not.toHaveBeenCalled();
  });

  test("omits span tree when --spans 0", async () => {
    getDetailedTraceSpy.mockResolvedValue(sampleSpans);

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(
      context,
      { json: false, web: false, spans: 0 },
      "test-org/test-project",
      "aaaa1111bbbb2222cccc3333dddd4444",
    );

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    // Summary should be present
    expect(output).toContain("aaaa1111bbbb2222cccc3333dddd4444");
    // Span tree details should not appear (no span_id rendered)
    // The footer should still be present (project-filtered hint for explicit target)
    expect(output).toContain("Filtered to project");
  });

  test("calls getDetailedTrace without project for org-scoped target", async () => {
    getDetailedTraceSpy.mockResolvedValue(sampleSpans);

    const { context } = createMockContext();
    const func = await loadCommand(viewCommand);

    await func.call(
      context,
      { json: false, web: false, spans: 100 },
      "my-org/",
      "aaaa1111bbbb2222cccc3333dddd4444",
    );

    expect(getDetailedTraceSpy).toHaveBeenCalledWith(
      "my-org",
      "aaaa1111bbbb2222cccc3333dddd4444",
      { additionalAttributes: ["span.status"] },
    );
  });

  test("throws ContextError when auto-detect cannot resolve a target", async () => {
    // Auto-detect returns null, then guideOrgProjectFailure (picker/enriched
    // error) also cannot resolve a target.
    resolveOrgAndProjectSpy.mockResolvedValue(null);
    vi.spyOn(resolveTarget, "guideOrgProjectFailure").mockRejectedValue(
      new ContextError("Organization and project", "sentry trace view <id>"),
    );

    const { context } = createMockContext();
    const func = await loadCommand(viewCommand);

    await expect(
      func.call(
        context,
        { json: false, web: false, spans: 100 },
        "aaaa1111bbbb2222cccc3333dddd4444",
      ),
    ).rejects.toThrow(ContextError);
  });

  test("a missing trace ID fails to parse, before any lookup", async () => {
    const { context } = createMockContext();
    const func = await loadCommand(viewCommand);

    const error = await func
      .call(context, { json: false, web: false, spans: 100 }, "my-org/web")
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ArgumentParseError);
    expect((error as ArgumentParseError).exception).toBeInstanceOf(
      ContextError,
    );
    expect(resolveOrgAndProjectSpy).not.toHaveBeenCalled();
    expect(getDetailedTraceSpy).not.toHaveBeenCalled();
  });

  test("recovers a malformed trace ID when it resolves", async () => {
    getDetailedTraceSpy.mockResolvedValue(sampleSpans);

    const { context } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(
      context,
      { json: true, web: false, spans: 100 },
      "my-org/aaaa1111bbbb2222cccc3333dddd4444ios",
    );

    expect(getDetailedTraceSpy).toHaveBeenCalledWith(
      "my-org",
      "aaaa1111bbbb2222cccc3333dddd4444",
      expect.anything(),
    );
  });

  test("resolves project search target", async () => {
    findProjectsBySlugSpy.mockResolvedValue({
      projects: [
        { slug: "frontend", orgSlug: "acme", id: "1", name: "Frontend" },
      ],
      orgs: [],
    });
    getDetailedTraceSpy.mockResolvedValue(sampleSpans);

    const { context } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(
      context,
      { json: true, web: false, spans: 100 },
      "frontend",
      "aaaa1111bbbb2222cccc3333dddd4444",
    );

    expect(findProjectsBySlugSpy).toHaveBeenCalledWith("frontend");
  });

  test("logs warning when args appear swapped", async () => {
    getDetailedTraceSpy.mockResolvedValue(sampleSpans);

    const { context } = createMockContext();
    const func = await loadCommand(viewCommand);
    // Trace ID first (no slash), target second (has slash) → swap detected (line 168-169)
    await func.call(
      context,
      { json: true, web: false, spans: 100 },
      "aaaa1111bbbb2222cccc3333dddd4444",
      "test-org/test-project",
    );

    // Command should complete (warning goes to the logger, not stdout)
    expect(getDetailedTraceSpy).toHaveBeenCalled();
  });

  test("logs suggestion when first arg looks like issue short ID", async () => {
    // "CAM-82X" as first arg matches issue short ID pattern.
    // parseOrgProjectArg("CAM-82X") → project-search, so we mock findProjectsBySlug.
    findProjectsBySlugSpy.mockResolvedValue({
      projects: [{ slug: "cam-82x", orgSlug: "cam-org", id: "1", name: "Cam" }],
      orgs: [],
    });
    getDetailedTraceSpy.mockResolvedValue(sampleSpans);
    setOrgRegion("cam-org", DEFAULT_SENTRY_URL);

    const { context } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(
      context,
      { json: true, web: false, spans: 100 },
      "CAM-82X",
      "aaaa1111bbbb2222cccc3333dddd4444",
    );

    // The suggestion path fires (looksLikeIssueShortId("CAM-82X") → true)
    expect(getDetailedTraceSpy).toHaveBeenCalled();
  });

  test("auto-recovers single-arg issue short ID to trace view", async () => {
    const traceIdFromEvent = "eeee1111ffff2222aaaa3333bbbb4444";
    resolveOrgSpy.mockResolvedValue({ org: "test-org" });
    getIssueByShortIdSpy.mockResolvedValue({
      id: "12345",
      shortId: "CLI-G5",
      title: "Test issue",
      project: issueProject("test-project"),
    });
    getLatestEventSpy.mockResolvedValue({
      eventID: "event-abc123",
      contexts: { trace: { trace_id: traceIdFromEvent } },
    });
    getDetailedTraceSpy.mockResolvedValue(sampleSpans);

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(context, { json: true, web: false, spans: 100 }, "CLI-G5");

    expect(resolveOrgSpy).toHaveBeenCalled();
    expect(getIssueByShortIdSpy).toHaveBeenCalledWith("test-org", "CLI-G5");
    expect(getLatestEventSpy).toHaveBeenCalledWith("test-org", "12345");
    expect(getDetailedTraceSpy).toHaveBeenCalledWith(
      "test-org",
      traceIdFromEvent,
      { additionalAttributes: undefined },
    );

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    const parsed = JSON.parse(output);
    expect(parsed).toHaveProperty("traceId");
  });

  test("auto-recovery throws ValidationError when event has no trace context", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "test-org" });
    getIssueByShortIdSpy.mockResolvedValue({
      id: "12345",
      shortId: "CLI-G5",
      title: "Test issue",
      project: issueProject("test-project"),
    });
    getLatestEventSpy.mockResolvedValue({
      eventID: "event-abc123",
      contexts: {},
    });

    const { context } = createMockContext();
    const func = await loadCommand(viewCommand);

    await expect(
      func.call(context, { json: false, web: false, spans: 100 }, "CLI-G5"),
    ).rejects.toThrow(ValidationError);
  });

  test("auto-recovery throws ContextError when no org resolved", async () => {
    resolveOrgSpy.mockResolvedValue(null);

    const { context } = createMockContext();
    const func = await loadCommand(viewCommand);

    await expect(
      func.call(context, { json: false, web: false, spans: 100 }, "CLI-G5"),
    ).rejects.toThrow(ContextError);
  });

  test("--json auto-enables detail fetching", async () => {
    getDetailedTraceSpy.mockResolvedValue(sampleSpans);

    const { context } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(
      context,
      { json: true, web: false, spans: 100 },
      "test-org/test-project",
      "aaaa1111bbbb2222cccc3333dddd4444",
    );

    expect(fetchMultiSpanDetailsSpy).toHaveBeenCalled();
  });

  test("--full flag enables detail fetching in human mode", async () => {
    getDetailedTraceSpy.mockResolvedValue(sampleSpans);

    const { context } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(
      context,
      { json: false, full: true, web: false, spans: 100 },
      "test-org/test-project",
      "aaaa1111bbbb2222cccc3333dddd4444",
    );

    expect(fetchMultiSpanDetailsSpy).toHaveBeenCalled();
  });

  test("human mode without --full does not fetch details", async () => {
    getDetailedTraceSpy.mockResolvedValue(sampleSpans);

    const { context } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(
      context,
      { json: false, web: false, spans: 100 },
      "test-org/test-project",
      "aaaa1111bbbb2222cccc3333dddd4444",
    );

    expect(fetchMultiSpanDetailsSpy).not.toHaveBeenCalled();
  });

  test("--json output includes data dict when details are available", async () => {
    getDetailedTraceSpy.mockResolvedValue(sampleSpans);
    fetchMultiSpanDetailsSpy.mockResolvedValue(
      new Map([
        [
          "span-root-001",
          {
            itemId: "span-root-001",
            timestamp: "2024-01-30T13:32:15Z",
            attributes: [
              { name: "http.url", type: "str", value: "https://example.com" },
              { name: "span.op", type: "str", value: "http.server" },
            ],
            meta: {},
            links: null,
          },
        ],
      ]),
    );

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(
      context,
      { json: true, web: false, spans: 100 },
      "test-org/test-project",
      "aaaa1111bbbb2222cccc3333dddd4444",
    );

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    const parsed = JSON.parse(output);
    // Root span should have a data dict with filtered attributes
    const rootSpan = parsed.spans[0];
    expect(rootSpan.data).toBeDefined();
    // http.url should be included (not in REDUNDANT_DETAIL_ATTRS)
    expect(rootSpan.data["http.url"]).toBe("https://example.com");
    // span.op should be filtered out (in REDUNDANT_DETAIL_ATTRS)
    expect(rootSpan.data["span.op"]).toBeUndefined();
  });
});

// ============================================================================
// flattenSpanTree
// ============================================================================

describe("flattenSpanTree", () => {
  test("returns empty array for empty input", () => {
    expect(flattenSpanTree([])).toEqual([]);
  });

  test("returns single span for single root", () => {
    const span: TraceSpan = {
      span_id: "a",
      start_timestamp: 1,
    };
    const result = flattenSpanTree([span]);
    expect(result).toHaveLength(1);
    expect(result[0]?.span_id).toBe("a");
  });

  test("returns all spans in depth-first order", () => {
    const tree: TraceSpan[] = [
      {
        span_id: "root",
        start_timestamp: 1,
        children: [
          {
            span_id: "child-1",
            start_timestamp: 2,
            children: [{ span_id: "grandchild-1", start_timestamp: 3 }],
          },
          { span_id: "child-2", start_timestamp: 4 },
        ],
      },
    ];
    const result = flattenSpanTree(tree);
    const ids = result.map((s) => s.span_id);
    expect(ids).toEqual(["root", "child-1", "grandchild-1", "child-2"]);
  });

  test("handles multiple roots", () => {
    const tree: TraceSpan[] = [
      { span_id: "root-1", start_timestamp: 1 },
      { span_id: "root-2", start_timestamp: 2 },
    ];
    const result = flattenSpanTree(tree);
    expect(result).toHaveLength(2);
    expect(result[0]?.span_id).toBe("root-1");
    expect(result[1]?.span_id).toBe("root-2");
  });

  test("leaves out errors whose span is missing", () => {
    const result = flattenSpanTree([
      { span_id: "root", start_timestamp: 1 },
      { span_id: "e1", start_timestamp: 1, event_type: "error" },
    ]);
    expect(result.map(({ span_id }) => span_id)).toEqual(["root"]);
  });

  test("handles spans with empty children array", () => {
    const tree: TraceSpan[] = [
      { span_id: "root", start_timestamp: 1, children: [] },
    ];
    const result = flattenSpanTree(tree);
    expect(result).toHaveLength(1);
  });
});
