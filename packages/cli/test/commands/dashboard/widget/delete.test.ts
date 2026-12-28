/**
 * Dashboard Widget Delete Command Tests
 *
 * Tests for the widget delete command in src/commands/dashboard/widget/delete.ts.
 * Uses spyOn pattern to mock API client and resolve-target.
 */

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
  type MockInstance,
} from "vitest";

import { deleteCommand } from "../../../../src/commands/dashboard/widget/delete.js";

vi.mock("../../../../src/lib/api-client.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../../src/lib/api-client.js")>();
  const { mockFunctionExports } = await import("../../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as apiClient from "../../../../src/lib/api-client.js";
import { ValidationError } from "../../../../src/lib/errors.js";

vi.mock("../../../../src/lib/resolve-target.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../../src/lib/resolve-target.js")
    >();
  const { mockFunctionExports } = await import("../../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as resolveTarget from "../../../../src/lib/resolve-target.js";
import type { DashboardDetail } from "../../../../src/types/dashboard.js";
import { loadCommand, at, rejection } from "../../../helpers.js";
import type { Writer } from "../../../../src/types/index.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createMockContext(cwd = "/tmp") {
  const stdoutWrite = vi.fn<Writer["write"]>(() => true);
  return {
    context: {
      stdout: { write: stdoutWrite },
      stderr: { write: vi.fn<Writer["write"]>(() => true) },
      cwd,
    },
    stdoutWrite,
  };
}

// ---------------------------------------------------------------------------
// Test data
// ---------------------------------------------------------------------------

const sampleDashboard: DashboardDetail = {
  id: "123",
  title: "My Dashboard",
  widgets: [
    {
      title: "Error Count",
      displayType: "big_number",
      widgetType: "spans",
      queries: [
        {
          name: "",
          conditions: "",
          columns: [],
          aggregates: ["count()"],
          fields: ["count()"],
        },
      ],
      layout: { x: 0, y: 0, w: 2, h: 1 },
    },
    {
      title: "Slow Spans",
      displayType: "table",
      widgetType: "spans",
      queries: [
        {
          name: "",
          conditions: "",
          columns: ["span.description"],
          aggregates: ["p95(span.duration)", "count()"],
          fields: ["span.description", "p95(span.duration)", "count()"],
        },
      ],
      layout: { x: 2, y: 0, w: 4, h: 2 },
    },
  ],
  dateCreated: "2026-03-01T10:00:00Z",
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("dashboard widget delete", () => {
  let getDashboardSpy: MockInstance<(typeof apiClient)["getDashboard"]>;
  let updateDashboardSpy: MockInstance<(typeof apiClient)["updateDashboard"]>;
  let resolveOrgOnlyTargetSpy: MockInstance<
    (typeof resolveTarget)["resolveOrgOnlyTarget"]
  >;

  beforeEach(() => {
    getDashboardSpy = vi.spyOn(apiClient, "getDashboard");
    updateDashboardSpy = vi.spyOn(apiClient, "updateDashboard");
    resolveOrgOnlyTargetSpy = vi.spyOn(resolveTarget, "resolveOrgOnlyTarget");

    // Default mocks
    resolveOrgOnlyTargetSpy.mockResolvedValue("acme-corp");
    getDashboardSpy.mockResolvedValue(sampleDashboard);
    updateDashboardSpy.mockImplementation(async (_org, _id, body) => ({
      ...sampleDashboard,
      widgets: body.widgets,
    }));
  });

  afterEach(() => {
    getDashboardSpy.mockRestore();
    updateDashboardSpy.mockRestore();
    resolveOrgOnlyTargetSpy.mockRestore();
  });

  test("deletes widget by index", async () => {
    const { context } = createMockContext();
    const func = await loadCommand(deleteCommand);
    await func.call(context, { json: false, yes: true, index: 0 }, "123");

    expect(getDashboardSpy).toHaveBeenCalledWith("acme-corp", "123");
    expect(updateDashboardSpy).toHaveBeenCalledWith(
      "acme-corp",
      "123",
      expect.objectContaining({
        widgets: expect.not.arrayContaining([
          expect.objectContaining({ title: "Error Count" }),
        ]),
      }),
    );
    // Only one widget should remain after deleting index 0
    const body = at(updateDashboardSpy.mock.calls, 0)[2];
    expect(body.widgets.length).toBe(1);
    expect(at(body.widgets, 0).title).toBe("Slow Spans");
  });

  test("deletes widget by title", async () => {
    const { context } = createMockContext();
    const func = await loadCommand(deleteCommand);
    await func.call(
      context,
      { json: false, yes: true, title: "Slow Spans" },
      "123",
    );

    const body = at(updateDashboardSpy.mock.calls, 0)[2];
    expect(body.widgets.length).toBe(1);
    expect(at(body.widgets, 0).title).toBe("Error Count");
  });

  test("throws ValidationError when nothing names the widget", async () => {
    const { context } = createMockContext();
    const func = await loadCommand(deleteCommand);

    const err = await rejection(
      func.call(context, { json: false, yes: true }, "123"),
    );
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.message).toContain("Name the widget after the dashboard");
  });

  test.each([
    ["0", "Slow Spans"],
    ["slow spans", "Error Count"],
  ])("deletes the widget the positional %s names", async (widget, kept) => {
    const { context } = createMockContext();
    const func = await loadCommand(deleteCommand);
    await func.call(context, { json: false, yes: true }, "123", widget);

    const body = at(updateDashboardSpy.mock.calls, 0)[2];
    expect(body.widgets.map((w) => w.title)).toEqual([kept]);
  });

  test("takes the widget after an org and dashboard", async () => {
    const { context } = createMockContext();
    const func = await loadCommand(deleteCommand);
    await func.call(context, { json: false, yes: true }, "my-org/", "123", "1");

    expect(resolveOrgOnlyTargetSpy).toHaveBeenCalledWith(
      expect.objectContaining({ org: "my-org" }),
      "/tmp",
      "dashboard",
      expect.any(String),
    );
    expect(getDashboardSpy).toHaveBeenCalledWith("acme-corp", "123");
    const body = at(updateDashboardSpy.mock.calls, 0)[2];
    expect(body.widgets.map((w) => w.title)).toEqual(["Error Count"]);
  });

  test("reads every positional as the dashboard with the deprecated --index", async () => {
    const { context } = createMockContext();
    const func = await loadCommand(deleteCommand);
    await func.call(
      context,
      { json: false, yes: true, index: 0 },
      "my-org/",
      "123",
    );

    expect(resolveOrgOnlyTargetSpy).toHaveBeenCalledWith(
      expect.objectContaining({ org: "my-org" }),
      "/tmp",
      "dashboard",
      expect.any(String),
    );
    expect(getDashboardSpy).toHaveBeenCalledWith("acme-corp", "123");
    const body = at(updateDashboardSpy.mock.calls, 0)[2];
    expect(body.widgets.map((w) => w.title)).toEqual(["Slow Spans"]);
  });

  test("a number is a widget title when a widget has that title", async () => {
    getDashboardSpy.mockResolvedValue({
      ...sampleDashboard,
      widgets: sampleDashboard.widgets?.map((w, i) =>
        i === 1 ? { ...w, title: "0" } : w,
      ),
    });
    const { context } = createMockContext();
    const func = await loadCommand(deleteCommand);
    await func.call(context, { json: false, yes: true }, "123", "0");

    const body = at(updateDashboardSpy.mock.calls, 0)[2];
    expect(body.widgets.map((w) => w.title)).toEqual(["Error Count"]);
  });

  test("throws ValidationError when index is out of range", async () => {
    const { context } = createMockContext();
    const func = await loadCommand(deleteCommand);

    const err = await rejection(
      func.call(context, { json: false, yes: true, index: 99 }, "123"),
    );
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.message).toContain("out of range");
  });

  test("human output contains 'Removed widget' and title", async () => {
    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(deleteCommand);
    await func.call(context, { json: false, yes: true, index: 0 }, "123");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain("Removed widget");
    expect(output).toContain("Error Count");
  });
});
