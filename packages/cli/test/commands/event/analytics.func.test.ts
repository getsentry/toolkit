import type { ListOrganizationEventsDroppedResponse } from "@sentry/api";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  analyticsCommand,
  parseDropQuery,
} from "../../../src/commands/event/analytics.js";

vi.mock("../../../src/lib/api-client.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/api-client.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as apiClient from "../../../src/lib/api-client.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as resolveTarget from "../../../src/lib/resolve-target.js";
import { parsePeriod } from "../../../src/lib/time-range.js";
import { loadCommand } from "../../helpers.js";
import type { Writer } from "../../../src/types/index.js";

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

function boundTarget(org: string, project: string) {
  return { resolved: Promise.resolve({ org, project }) };
}

function response(
  overrides: Partial<ListOrganizationEventsDroppedResponse> = {},
): ListOrganizationEventsDroppedResponse {
  return {
    meta: {
      dataset: "errors",
      start: 0,
      end: 10,
      interval: 1,
      suppressedDrops: [],
    },
    droppedEvents: [],
    acceptedEvents: [],
    ...overrides,
  };
}

let getDroppedEventsSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.spyOn(resolveTarget, "fetchProjectId").mockResolvedValue(42);
  getDroppedEventsSpy = vi.spyOn(apiClient, "getDroppedEvents");
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("event analytics", () => {
  test("sends the resolved numeric project id and API dataset", async () => {
    getDroppedEventsSpy.mockResolvedValue(response());

    const { context } = createMockContext();
    const func = await loadCommand(analyticsCommand);
    await func.call(
      context,
      { dataset: "tracemetrics", period: parsePeriod("24h"), json: true },
      boundTarget("my-org", "my-proj"),
    );

    expect(getDroppedEventsSpy).toHaveBeenCalledWith(
      "my-org",
      expect.objectContaining({
        dataset: "tracemetrics",
        projectId: "42",
        statsPeriod: "24h",
      }),
    );
  });

  test("renders a no-dropped-events hint when empty", async () => {
    getDroppedEventsSpy.mockResolvedValue(response());

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(analyticsCommand);
    await func.call(
      context,
      { dataset: "errors", period: parsePeriod("90d"), json: false },
      boundTarget("my-org", "my-proj"),
    );

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain("No dropped events for my-org/my-proj");
  });

  test("hints that nothing was dropped when only accepted volume exists", async () => {
    getDroppedEventsSpy.mockResolvedValue(
      response({
        acceptedEvents: [
          {
            type: "error",
            category: "error",
            outcome: "accepted",
            reason: "accepted",
            start: 0,
            end: 1,
            count: 7,
            tags: [],
          },
        ],
      }),
    );

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(analyticsCommand);
    await func.call(
      context,
      { dataset: "errors", period: parsePeriod("90d"), json: false },
      boundTarget("my-org", "my-proj"),
    );

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain("Accepted: 7 (100.00%)");
    expect(output).toContain("No dropped events for my-org/my-proj");
  });

  test("emits summarized rows as JSON", async () => {
    getDroppedEventsSpy.mockResolvedValue(
      response({
        droppedEvents: [
          {
            type: "error",
            category: "error",
            outcome: "rate_limited",
            reason: "key_quota",
            start: 0,
            end: 1,
            count: 5,
            tags: ["unintentional"],
          },
        ],
      }),
    );

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(analyticsCommand);
    await func.call(
      context,
      { dataset: "errors", period: parsePeriod("90d"), json: true },
      boundTarget("my-org", "my-proj"),
    );

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    const parsed = JSON.parse(output);
    const rows = Array.isArray(parsed) ? parsed : parsed.data;
    expect(rows[0].outcome).toBe("rate_limited");
    expect(rows[0].reason).toBe("key_quota");
    expect(rows[0].events).toBe(5);
  });

  test("sends --time-series and the --query filters, and adds a series to each row", async () => {
    getDroppedEventsSpy.mockResolvedValue(
      response({
        meta: {
          dataset: "errors",
          start: 0,
          end: 7_200_000,
          interval: 3_600_000,
          suppressedDrops: [],
        },
        droppedEvents: [
          {
            type: "system",
            category: "error",
            outcome: "rate_limited",
            reason: "spike_protection",
            start: 3_600_000,
            end: 7_200_000,
            count: 5,
            tags: ["unintentional"],
          },
        ],
      }),
    );

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(analyticsCommand);
    await func.call(
      context,
      {
        dataset: "errors",
        period: parsePeriod("2h"),
        "time-series": "1h",
        query: parseDropQuery("outcome:rate_limited reason:spike_protection"),
        json: true,
      },
      boundTarget("my-org", "my-proj"),
    );

    expect(getDroppedEventsSpy).toHaveBeenCalledWith(
      "my-org",
      expect.objectContaining({
        statsPeriod: "2h",
        interval: "1h",
        outcome: "rate_limited",
        reason: "spike_protection",
      }),
    );
    const rows = JSON.parse(stdoutWrite.mock.calls.map((c) => c[0]).join(""));
    expect(rows[0].series).toEqual([
      { start: 0, end: 3_600_000, count: 0 },
      { start: 3_600_000, end: 7_200_000, count: 5 },
    ]);
  });

  test("--time-series auto picks a bucket for the period", async () => {
    const { context } = createMockContext();
    const func = await loadCommand(analyticsCommand);
    await func.call(
      context,
      {
        dataset: "errors",
        period: parsePeriod("7d"),
        "time-series": "auto",
        json: true,
      },
      boundTarget("my-org", "my-proj"),
    );

    expect(getDroppedEventsSpy).toHaveBeenCalledWith(
      "my-org",
      expect.objectContaining({ statsPeriod: "7d", interval: "30m" }),
    );
  });

  test.each([
    ["5m", "7d", "too many time buckets"],
    ["30s", "1h", "at least 60 seconds"],
  ])(
    "rejects --time-series %s over %s before querying",
    async (interval, period, message) => {
      const { context } = createMockContext();
      const func = await loadCommand(analyticsCommand);
      await expect(
        func.call(
          context,
          {
            dataset: "errors",
            period: parsePeriod(period),
            "time-series": interval,
            json: true,
          },
          boundTarget("my-org", "my-proj"),
        ),
      ).rejects.toThrow(message);
      expect(getDroppedEventsSpy).not.toHaveBeenCalled();
    },
  );

  describe("--query", () => {
    test.each([
      ["outcome:filtered", { outcome: "filtered" }],
      ["reason:key_quota", { reason: "key_quota" }],
      [
        'reason:"spike_protection"  outcome:rate_limited',
        { outcome: "rate_limited", reason: "spike_protection" },
      ],
    ])("parses %s", (query, expected) => {
      expect(parseDropQuery(query)).toEqual(expected);
    });

    test.each([
      "!outcome:filtered",
      "outcome:filtered OR outcome:invalid",
      "outcome:[filtered,invalid]",
      "reason:spike*",
      "reason:a reason:b",
      "release:1.0",
      "spike_protection",
    ])("rejects %s", (query) => {
      expect(() => parseDropQuery(query)).toThrow("Unsupported query term");
    });

    test("rejects an unknown outcome", () => {
      expect(() => parseDropQuery("outcome:dropped")).toThrow(
        'Unknown outcome "dropped"',
      );
    });
  });
});
