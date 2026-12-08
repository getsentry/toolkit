/**
 * Tests for `sentry timeseries-annotation list`.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { loadCommand } from "../../helpers.js";
import {
  listCommand,
  parseChoice,
} from "../../../src/commands/timeseries-annotation/list.js";
import { ValidationError } from "../../../src/lib/errors.js";
import type { TimeRange } from "../../../src/lib/time-range.js";
import type { TimeseriesAnnotation } from "../../../src/output-schemas/timeseries-annotation.js";

vi.mock("../../../src/lib/api-client.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/api-client.js")>();
  return Object.fromEntries(
    Object.entries(actual).map(([key, value]) => [
      key,
      typeof value === "function" ? vi.fn(value) : value,
    ]),
  );
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as apiClient from "../../../src/lib/api-client.js";

vi.mock("../../../src/lib/db/pagination.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/db/pagination.js")>();
  return Object.fromEntries(
    Object.entries(actual).map(([key, value]) => [
      key,
      typeof value === "function" ? vi.fn(value) : value,
    ]),
  );
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as paginationDb from "../../../src/lib/db/pagination.js";

vi.mock("../../../src/lib/resolve-target.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/resolve-target.js")>();
  return Object.fromEntries(
    Object.entries(actual).map(([key, value]) => [
      key,
      typeof value === "function" ? vi.fn(value) : value,
    ]),
  );
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as resolveTarget from "../../../src/lib/resolve-target.js";

const PERIOD: TimeRange = { type: "relative", period: "90d" };

const STORED: TimeseriesAnnotation = {
  id: "42",
  organizationId: "1",
  startTimestamp: "2026-03-01T00:00:00.000Z",
  endTimestamp: "2026-03-02T00:00:00.000Z",
  intervalType: "range",
  annotationType: "inbound_filter_change",
  scope: "errors",
  severity: "high",
  pinned: false,
  title: "Dropped legacy browsers",
  description: "Inbound filter now drops legacy browsers.",
  dateAdded: "2026-03-01T00:00:00.000Z",
};

const RELEASE: TimeseriesAnnotation = {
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

function createMockContext() {
  const stdoutWrite = vi.fn(() => true);
  return {
    context: {
      stdout: { write: stdoutWrite, isTTY: true },
      stderr: { write: vi.fn(() => true) },
      cwd: "/tmp",
      commandPrefix: ["sentry", "timeseries-annotation", "list"],
    },
    stdoutWrite,
  };
}

function flags(
  extra: {
    environment?: string[];
    scope?: string[];
    "annotation-type"?: string[];
    severity?: string[];
    sort?: "-timestamp" | "-annotationType" | "timestamp" | "annotationType";
    pin?: boolean;
    json?: boolean;
    period?: TimeRange;
  } = {},
) {
  return {
    json: false,
    fresh: false,
    limit: 25,
    period: PERIOD,
    ...extra,
  };
}

describe("parseChoice", () => {
  const parseScope = parseChoice(["global", "errors"], "scope");

  test("accepts a listed value", () => {
    expect(parseScope("errors")).toBe("errors");
  });

  test("rejects a value the server would not accept", () => {
    expect(() => parseScope("releases")).toThrow(ValidationError);
  });

  test("rejects kind as a sort value", () => {
    const parseSort = parseChoice(
      ["timestamp", "-timestamp", "annotationType", "-annotationType"],
      "sort",
    );
    expect(() => parseSort("kind")).toThrow(ValidationError);
    expect(() => parseSort("-kind")).toThrow(ValidationError);
    expect(parseSort("-timestamp")).toBe("-timestamp");
    expect(parseSort("annotationType")).toBe("annotationType");
  });
});

describe("timeseries-annotation list", () => {
  beforeEach(() => {
    vi.spyOn(apiClient, "listTimeseriesAnnotations");
    vi.spyOn(resolveTarget, "resolveOrgOptionalTarget").mockResolvedValue({
      org: "wat-org",
    });
    vi.spyOn(paginationDb, "resolveCursor").mockReturnValue({
      cursor: undefined,
      direction: "next",
    });
    vi.spyOn(paginationDb, "advancePaginationState").mockReturnValue(undefined);
    vi.spyOn(paginationDb, "hasPreviousPage").mockReturnValue(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("omits annotation type and prints release rows the server returned", async () => {
    vi.mocked(apiClient.listTimeseriesAnnotations).mockResolvedValue({
      data: [STORED, RELEASE],
    });
    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, flags(), undefined);

    expect(apiClient.listTimeseriesAnnotations).toHaveBeenCalledWith(
      "wat-org",
      expect.objectContaining({
        statsPeriod: "90d",
        limit: 25,
      }),
    );
    const query = vi.mocked(apiClient.listTimeseriesAnnotations).mock
      .calls[0]?.[1];
    expect(query?.annotationType).toBeUndefined();
    expect(query?.project).toBeUndefined();
    expect(query?.sort).toBeUndefined();
    expect(query?.pin).toBeUndefined();

    const output = stdoutWrite.mock.calls.map((call) => call[0]).join("");
    expect(output).toContain("inbound_filter_change");
    expect(output).toContain("errors");
    expect(output).toContain("high");
    expect(output).toContain("releases");
    expect(output).toContain("frontend@abc");
    expect(output).toContain("—");
  });

  test("passes project, filters, and an absolute window through", async () => {
    vi.mocked(resolveTarget.resolveOrgOptionalTarget).mockResolvedValue({
      org: "wat-org",
      project: "wat-project",
    });
    vi.mocked(apiClient.listTimeseriesAnnotations).mockResolvedValue({
      data: [],
    });
    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(
      context,
      flags({
        environment: ["prod"],
        scope: ["spans"],
        "annotation-type": ["inbound_filter_change"],
        severity: ["high"],
        sort: "-annotationType",
        pin: true,
        period: {
          type: "absolute",
          start: "2026-03-01T00:00:00.000Z",
          end: "2026-03-08T00:00:00.000Z",
        },
      }),
      "wat-org/wat-project",
    );

    expect(apiClient.listTimeseriesAnnotations).toHaveBeenCalledWith(
      "wat-org",
      {
        limit: 25,
        cursor: undefined,
        project: "wat-project",
        environment: ["prod"],
        scope: ["spans"],
        annotationType: ["inbound_filter_change"],
        severity: ["high"],
        start: "2026-03-01T00:00:00.000Z",
        end: "2026-03-08T00:00:00.000Z",
        sort: "-annotationType",
        pin: true,
      },
    );
    const output = stdoutWrite.mock.calls.map((call) => call[0]).join("");
    expect(output).toContain(
      "No timeseries annotations in wat-org/wat-project.",
    );
  });

  test("JSON is the page envelope, without rarity", async () => {
    vi.mocked(apiClient.listTimeseriesAnnotations).mockResolvedValue({
      data: [{ ...STORED, rarityScore: 0.5, rarityWindowDays: 90 }],
      nextCursor: "2:0:0",
    });
    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, flags({ json: true }), undefined);

    const parsed = JSON.parse(
      stdoutWrite.mock.calls.map((call) => call[0]).join(""),
    );
    expect(parsed.data).toEqual([STORED]);
    expect(parsed.data[0]).not.toHaveProperty("rarityScore");
    expect(parsed.data[0]).not.toHaveProperty("rarityWindowDays");
    expect(parsed.hasMore).toBe(true);
    expect(parsed.nextCursor).toBe("2:0:0");
  });
});
