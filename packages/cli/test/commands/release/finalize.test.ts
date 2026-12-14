/**
 * Release Finalize Command Tests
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
import { run } from "@stricli/core";
import { app } from "../../../src/app.js";
import { finalizeCommand } from "../../../src/commands/release/finalize.js";
import type { SentryContext } from "../../../src/context.js";

vi.mock("../../../src/lib/api-client.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/api-client.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as apiClient from "../../../src/lib/api-client.js";

vi.mock("../../../src/lib/resolve-target.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/resolve-target.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as resolveTarget from "../../../src/lib/resolve-target.js";
import type { SentryRelease } from "../../../src/types/index.js";
import { useTestConfigDir, loadCommand } from "../../helpers.js";
import type { Writer } from "../../../src/types/index.js";

useTestConfigDir("release-finalize-");

const finalizedRelease: SentryRelease = {
  id: 1,
  version: "1.0.0",
  shortVersion: "1.0.0",
  status: "open",
  dateCreated: "2025-01-01T00:00:00Z",
  dateReleased: "2025-06-15T12:00:00Z",
  commitCount: 5,
  deployCount: 0,
  newGroups: 0,
  versionInfo: null,
  data: {},
  authors: [],
  projects: [],
};

function createMockContext(cwd = "/tmp") {
  const stdoutWrite = vi.fn<Writer["write"]>(() => true);
  const stderrWrite = vi.fn<Writer["write"]>(() => true);
  return {
    context: {
      stdout: { write: stdoutWrite },
      stderr: { write: stderrWrite },
      cwd,
    },
    stdoutWrite,
    stderrWrite,
  };
}

describe("release finalize", () => {
  let updateReleaseSpy: MockInstance<(typeof apiClient)["updateRelease"]>;
  let resolveOrgSpy: MockInstance<(typeof resolveTarget)["resolveOrg"]>;

  beforeEach(() => {
    updateReleaseSpy = vi.spyOn(apiClient, "updateRelease");
    resolveOrgSpy = vi.spyOn(resolveTarget, "resolveOrg");
  });

  afterEach(() => {
    updateReleaseSpy.mockRestore();
    resolveOrgSpy.mockRestore();
  });

  test("finalizes a release", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });
    updateReleaseSpy.mockResolvedValue(finalizedRelease);

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(finalizeCommand);
    await func.call(context, { json: true }, "my-org/1.0.0");

    expect(updateReleaseSpy).toHaveBeenCalledWith(
      "my-org",
      "1.0.0",
      expect.objectContaining({ dateReleased: expect.any(String) }),
    );
    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    const parsed = JSON.parse(output);
    expect(parsed.dateReleased).toBe("2025-06-15T12:00:00Z");
  });

  test("--released takes a v3 Unix timestamp and sends ISO 8601", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });
    updateReleaseSpy.mockResolvedValue(finalizedRelease);

    const { context } = createMockContext();
    await run(
      app,
      ["release", "finalize", "my-org/1.0.0", "--released", "1700000000"],
      {
        ...context,
        process: { ...process, exitCode: undefined, stderr: context.stderr },
        env: process.env,
        homeDir: "/tmp",
        configDir: "/tmp",
        stdin: process.stdin,
      } as unknown as SentryContext,
    );

    expect(updateReleaseSpy).toHaveBeenCalledWith(
      "my-org",
      "1.0.0",
      expect.objectContaining({ dateReleased: "2023-11-14T22:13:20.000Z" }),
    );
  });

  test("throws when no version provided", async () => {
    const { context } = createMockContext();
    const func = await loadCommand(finalizeCommand);

    await expect(func.call(context, { json: false })).rejects.toThrow(
      "Release version",
    );
  });

  test("throws when org cannot be resolved", async () => {
    resolveOrgSpy.mockResolvedValue(null);

    const { context } = createMockContext();
    const func = await loadCommand(finalizeCommand);

    await expect(func.call(context, { json: false }, "1.0.0")).rejects.toThrow(
      "organization",
    );
  });
});
