/**
 * Dashboard Create Command Tests
 *
 * Tests for the dashboard create command in src/commands/dashboard/create.ts.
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

import { createCommand } from "../../../src/commands/dashboard/create.js";

vi.mock("../../../src/lib/api-client.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/api-client.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as apiClient from "../../../src/lib/api-client.js";
import { ContextError, ValidationError } from "../../../src/lib/errors.js";

vi.mock("../../../src/lib/resolve-target.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/resolve-target.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as resolveTarget from "../../../src/lib/resolve-target.js";
import type { DashboardDetail } from "../../../src/types/dashboard.js";
import { parseFailure, loadCommand, rejection } from "../../helpers.js";
import type { Writer } from "../../../src/types/index.js";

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
  widgets: [],
  dateCreated: "2026-03-01T10:00:00Z",
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("dashboard create", () => {
  let createDashboardSpy: MockInstance<(typeof apiClient)["createDashboard"]>;
  let resolveOrgSpy: MockInstance<(typeof resolveTarget)["resolveOrg"]>;
  let resolveAllTargetsSpy: MockInstance<
    (typeof resolveTarget)["resolveAllTargets"]
  >;
  let fetchProjectIdSpy: MockInstance<(typeof resolveTarget)["fetchProjectId"]>;

  beforeEach(() => {
    createDashboardSpy = vi.spyOn(apiClient, "createDashboard");
    resolveOrgSpy = vi.spyOn(resolveTarget, "resolveOrg");
    resolveAllTargetsSpy = vi.spyOn(resolveTarget, "resolveAllTargets");
    fetchProjectIdSpy = vi.spyOn(resolveTarget, "fetchProjectId");

    // Default mocks
    resolveOrgSpy.mockResolvedValue({ org: "acme-corp" });
    resolveAllTargetsSpy.mockResolvedValue({ targets: [] });
    createDashboardSpy.mockResolvedValue(sampleDashboard);
    fetchProjectIdSpy.mockResolvedValue(999);
  });

  afterEach(() => {
    createDashboardSpy.mockRestore();
    resolveOrgSpy.mockRestore();
    resolveAllTargetsSpy.mockRestore();
    fetchProjectIdSpy.mockRestore();
  });

  test("creates dashboard with title and verifies API args", async () => {
    const { context } = createMockContext();
    const func = await loadCommand(createCommand);
    await func.call(context, { json: false }, "My Dashboard");

    expect(createDashboardSpy).toHaveBeenCalledWith("acme-corp", {
      title: "My Dashboard",
      widgets: [],
      projects: undefined,
    });
  });

  test("JSON output contains dashboard data and url", async () => {
    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(createCommand);
    await func.call(context, { json: true }, "My Dashboard");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    const parsed = JSON.parse(output);
    expect(parsed.id).toBe("123");
    expect(parsed.title).toBe("My Dashboard");
    expect(parsed.url).toContain("dashboard/123");
  });

  test("human output contains 'Created dashboard' and title", async () => {
    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(createCommand);
    await func.call(context, { json: false }, "My Dashboard");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain("Created dashboard");
    expect(output).toContain("My Dashboard");
  });

  test("throws ValidationError when title is missing", async () => {
    const { context } = createMockContext();
    const func = await loadCommand(createCommand);

    const err = parseFailure(
      await rejection(func.call(context, { json: false })),
    );
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.message).toContain("Dashboard title is required");
    expect(createDashboardSpy).not.toHaveBeenCalled();
  });

  test("two args parses target + title correctly", async () => {
    const { context } = createMockContext();
    const func = await loadCommand(createCommand);
    await func.call(context, { json: false }, "my-org/", "My Dashboard");

    expect(createDashboardSpy).toHaveBeenCalledWith("my-org", {
      title: "My Dashboard",
      widgets: [],
      projects: undefined,
    });
  });

  test("words after the target are one title", async () => {
    const { context } = createMockContext();
    const func = await loadCommand(createCommand);
    await func.call(context, { json: false }, "my-org/", "My", "Dashboard");

    expect(createDashboardSpy).toHaveBeenCalledWith("my-org", {
      title: "My Dashboard",
      widgets: [],
      projects: undefined,
    });
  });

  test("throws ContextError when org cannot be resolved", async () => {
    resolveOrgSpy.mockResolvedValue(null);

    const { context } = createMockContext();
    const func = await loadCommand(createCommand);

    await expect(
      func.call(context, { json: false }, "My Dashboard"),
    ).rejects.toThrow(ContextError);
  });

  test("explicit org/project target calls fetchProjectId", async () => {
    const { context } = createMockContext();
    const func = await loadCommand(createCommand);
    await func.call(
      context,
      { json: false },
      "my-org/my-project",
      "My Dashboard",
    );

    expect(fetchProjectIdSpy).toHaveBeenCalledWith("my-org", "my-project");
  });

  test("rejects blank or whitespace-only titles", async () => {
    const { context } = createMockContext();
    const func = await loadCommand(createCommand);

    const singleErr = parseFailure(
      await rejection(func.call(context, { json: false }, "   ")),
    );
    expect(singleErr).toBeInstanceOf(ValidationError);
    expect(singleErr.message).toContain("Dashboard title is required");

    const targetedErr = parseFailure(
      await rejection(func.call(context, { json: false }, "my-org/", "   ")),
    );
    expect(targetedErr).toBeInstanceOf(ValidationError);
    expect(targetedErr.message).toContain("Dashboard title is required");
    expect(createDashboardSpy).not.toHaveBeenCalled();
  });

  test("skips failed project ID enrichment without aborting dashboard creation", async () => {
    const getProjectSpy = vi
      .spyOn(apiClient, "getProject")
      .mockRejectedValue(new Error("project lookup failed"));
    resolveAllTargetsSpy.mockResolvedValue({
      targets: [
        {
          org: "acme-corp",
          project: "existing",
          orgDisplay: "acme-corp",
          projectDisplay: "existing",
          projectId: 42,
        },
        {
          org: "acme-corp",
          project: "missing-id",
          orgDisplay: "acme-corp",
          projectDisplay: "missing-id",
        },
      ],
    });

    try {
      const { context } = createMockContext();
      const func = await loadCommand(createCommand);
      await func.call(context, { json: false }, "My Dashboard");

      expect(getProjectSpy).toHaveBeenCalledWith("acme-corp", "missing-id");
      expect(createDashboardSpy).toHaveBeenCalledWith("acme-corp", {
        title: "My Dashboard",
        widgets: [],
        projects: [42],
      });
    } finally {
      getProjectSpy.mockRestore();
    }
  });
});
