/**
 * Release Create Command Tests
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
import { createCommand } from "../../../src/commands/release/create.js";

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

const saveRepositoryLink = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../../../src/lib/repository-link.js", () => ({ saveRepositoryLink }));

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as resolveTarget from "../../../src/lib/resolve-target.js";
import type { SentryRelease } from "../../../src/types/index.js";
import { ContextError } from "../../../src/lib/errors.js";
import { useTestConfigDir, loadCommand, at } from "../../helpers.js";
import type { Writer } from "../../../src/types/index.js";

useTestConfigDir("release-create-");

const sampleRelease: SentryRelease = {
  id: 1,
  version: "1.0.0",
  shortVersion: "1.0.0",
  status: "open",
  dateCreated: "2025-01-01T00:00:00Z",
  dateReleased: null,
  commitCount: 0,
  deployCount: 0,
  newGroups: 0,
  versionInfo: null,
  data: {},
  authors: [],
  projects: [
    {
      id: 1,
      slug: "my-project",
      name: "My Project",
      platform: null,
      platforms: null,
      hasHealthData: false,
      newGroups: 0,
    },
  ],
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

describe("release create", () => {
  let createReleaseSpy: MockInstance<(typeof apiClient)["createRelease"]>;
  let resolveOrgSpy: MockInstance<(typeof resolveTarget)["resolveOrg"]>;
  let resolveOrgAndProjectSpy: MockInstance<
    (typeof resolveTarget)["resolveOrgAndProject"]
  >;

  beforeEach(() => {
    createReleaseSpy = vi.spyOn(apiClient, "createRelease");
    resolveOrgSpy = vi.spyOn(resolveTarget, "resolveOrg");
    resolveOrgAndProjectSpy = vi.spyOn(resolveTarget, "resolveOrgAndProject");
    // Project detection runs for real and stops at SENTRY_PROJECT.
    vi.stubEnv("SENTRY_PROJECT", "my-org/my-project");
  });

  afterEach(() => {
    createReleaseSpy.mockRestore();
    resolveOrgSpy.mockRestore();
    resolveOrgAndProjectSpy.mockRestore();
    vi.unstubAllEnvs();
  });

  test("creates a release in the detected project without --project", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });
    createReleaseSpy.mockResolvedValue(sampleRelease);

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(createCommand);
    await func.call(context, { finalize: false, json: true }, "my-org/1.0.0");

    expect(createReleaseSpy).toHaveBeenCalledWith("my-org", {
      version: "1.0.0",
      projects: ["my-project"],
    });
    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    const parsed = JSON.parse(output);
    expect(parsed.version).toBe("1.0.0");
  });

  test("--project wins over the detected project", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });
    createReleaseSpy.mockResolvedValue(sampleRelease);

    const { context } = createMockContext();
    const func = await loadCommand(createCommand);
    await func.call(
      context,
      { finalize: false, project: ["proj-a,proj-b", "proj-c"], json: true },
      "1.0.0",
    );

    expect(createReleaseSpy).toHaveBeenCalledWith("my-org", {
      version: "1.0.0",
      projects: ["proj-a", "proj-b", "proj-c"],
    });
    expect(resolveOrgAndProjectSpy).not.toHaveBeenCalled();
  });

  test("fails before the request when the detected project is in another org", async () => {
    vi.stubEnv("SENTRY_PROJECT", "other-org/web");
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });

    const { context } = createMockContext();
    const func = await loadCommand(createCommand);
    const error = await func
      .call(context, { finalize: false, json: true }, "my-org/1.0.0")
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ContextError);
    const { message } = error as ContextError;
    expect(message).toContain("sentry release create my-org/1.0.0 --project");
    expect(message).toContain("SENTRY_PROJECT=my-org/<project>");
    expect(message).toContain(
      "The detected project 'other-org/web' (from SENTRY_PROJECT env var) is not in organization 'my-org'.",
    );
    expect(createReleaseSpy).not.toHaveBeenCalled();
  });

  test("fails before the request when no project is detected", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });
    resolveOrgAndProjectSpy.mockResolvedValue(null);

    const { context } = createMockContext();
    const func = await loadCommand(createCommand);
    const error = await func
      .call(context, { finalize: false, json: true }, "1.0.0")
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ContextError);
    const { message } = error as ContextError;
    expect(message).toContain("Project is required.");
    expect(message).toContain("--project <project>");
    expect(message).toContain("SENTRY_PROJECT");
    expect(createReleaseSpy).not.toHaveBeenCalled();
  });

  test("passes --project flag", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });
    createReleaseSpy.mockResolvedValue(sampleRelease);

    const { context } = createMockContext();
    const func = await loadCommand(createCommand);
    await func.call(
      context,
      { finalize: false, project: ["my-project"], json: true },
      "1.0.0",
    );

    expect(createReleaseSpy).toHaveBeenCalledWith("my-org", {
      version: "1.0.0",
      projects: ["my-project"],
    });
  });

  test("--finalize sets dateReleased", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });
    createReleaseSpy.mockResolvedValue({
      ...sampleRelease,
      dateReleased: "2025-01-01T00:00:00Z",
    });

    const { context } = createMockContext();
    const func = await loadCommand(createCommand);
    await func.call(context, { finalize: true, json: true }, "1.0.0");

    const call = at(createReleaseSpy.mock.calls, 0);
    const body = call[1];
    expect(body.dateReleased).toBeDefined();
    expect(typeof body.dateReleased).toBe("string");
  });

  test("passes --ref flag", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });
    createReleaseSpy.mockResolvedValue(sampleRelease);

    const { context } = createMockContext();
    const func = await loadCommand(createCommand);
    await func.call(
      context,
      { finalize: false, ref: "main", json: true },
      "1.0.0",
    );

    expect(createReleaseSpy).toHaveBeenCalledWith("my-org", {
      version: "1.0.0",
      projects: ["my-project"],
      ref: "main",
    });
  });

  test("--dry-run outputs a release-shaped preview without calling the API", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(createCommand);
    await func.call(
      context,
      {
        finalize: true,
        project: ["proj-a, proj-b"],
        ref: "main",
        "dry-run": true,
        json: true,
      },
      "1.0.0",
    );

    expect(createReleaseSpy).not.toHaveBeenCalled();
    const parsed = JSON.parse(stdoutWrite.mock.calls.map((c) => c[0]).join(""));
    // Same project shape as a real create: objects, not slug strings.
    expect(parsed).toMatchObject({
      dryRun: true,
      version: "1.0.0",
      projects: [{ slug: "proj-a" }, { slug: "proj-b" }],
      ref: "main",
    });
    expect(typeof parsed.dateReleased).toBe("string");
    expect(parsed).not.toHaveProperty("finalize");
  });

  test.each([false, true])(
    "links the detected project to the repository, but not with --dry-run (dryRun=%s)",
    async (dryRun) => {
      saveRepositoryLink.mockClear();
      const detected = {
        org: "my-org",
        project: "my-project",
        orgDisplay: "my-org",
        projectDisplay: "my-project",
        fromDsn: true,
      } as const;
      resolveOrgSpy.mockResolvedValue({ org: "my-org" });
      resolveOrgAndProjectSpy.mockResolvedValue(detected);
      createReleaseSpy.mockResolvedValue(sampleRelease);

      const func = await loadCommand(createCommand);
      await func.call(
        createMockContext("/repo").context,
        { finalize: false, "dry-run": dryRun, json: true },
        "1.0.0",
      );

      expect(saveRepositoryLink.mock.calls).toEqual(
        dryRun ? [] : [["/repo", detected]],
      );
    },
  );

  test("--dry-run previews the detected project", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(createCommand);
    await func.call(
      context,
      { finalize: false, "dry-run": true, json: false },
      "1.0.0",
    );

    expect(createReleaseSpy).not.toHaveBeenCalled();
    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain("in projects: my-project");
  });

  test("--dry-run --fields filters the preview like a created release", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(createCommand);
    await func.call(
      context,
      {
        finalize: false,
        project: ["proj-a"],
        "dry-run": true,
        json: true,
        fields: ["version", "projects.slug"],
      },
      "1.0.0",
    );

    const parsed = JSON.parse(stdoutWrite.mock.calls.map((c) => c[0]).join(""));
    expect(parsed).toEqual({
      version: "1.0.0",
      projects: [{ slug: "proj-a" }],
    });
  });

  test("throws when no version provided", async () => {
    const { context } = createMockContext();
    const func = await loadCommand(createCommand);

    await expect(
      func.call(context, { finalize: false, json: false }),
    ).rejects.toThrow("Release version");
  });
});
