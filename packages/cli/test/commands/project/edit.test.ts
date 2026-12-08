/**
 * Project Edit Command Tests
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { editCommand } from "../../../src/commands/project/edit.js";
import { loadCommand } from "../../helpers.js";

vi.mock("../../../src/lib/api-client.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/api-client.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as apiClient from "../../../src/lib/api-client.js";
import { ValidationError } from "../../../src/lib/errors.js";

vi.mock("../../../src/lib/resolve-target.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/resolve-target.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as resolveTarget from "../../../src/lib/resolve-target.js";
import type { Writer } from "../../../src/types/index.js";

const flags = { json: false };

function createMockContext() {
  const stdoutWrite = vi.fn<Writer["write"]>(() => true);
  return {
    context: {
      stdout: { write: stdoutWrite },
      stderr: { write: vi.fn<Writer["write"]>(() => true) },
      cwd: "/tmp",
      commandPrefix: ["sentry", "project", "edit"],
    },
    output: () => stdoutWrite.mock.calls.map((c) => c[0]).join(""),
  };
}

describe("project edit", () => {
  const updateSpy = vi.spyOn(apiClient, "updateProject");
  const resolveSpy = vi.spyOn(resolveTarget, "resolveProjectBoundTarget");

  beforeEach(() => {
    resolveSpy.mockResolvedValue({ org: "acme", project: "web" });
    updateSpy.mockResolvedValue({
      id: "9",
      slug: "web-frontend",
      name: "Web Frontend",
      platform: "javascript-nextjs",
    });
  });

  afterEach(() => {
    updateSpy.mockReset();
    resolveSpy.mockReset();
  });

  test("sends only the given fields", async () => {
    const { context, output } = createMockContext();
    const func = await loadCommand(editCommand);
    await func.call(
      context,
      { ...flags, name: "Web Frontend", slug: "web-frontend" },
      "acme/web",
    );

    expect(updateSpy).toHaveBeenCalledWith("acme", "web", {
      name: "Web Frontend",
      slug: "web-frontend",
    });
    expect(output()).toContain("Updated project web-frontend");
  });

  test("JSON output is the updated project", async () => {
    const { context, output } = createMockContext();
    const func = await loadCommand(editCommand);
    await func.call(
      context,
      { ...flags, json: true, platform: "javascript-nextjs" },
      "acme/web",
    );

    expect(updateSpy).toHaveBeenCalledWith("acme", "web", {
      platform: "javascript-nextjs",
    });
    expect(JSON.parse(output())).toMatchObject({
      slug: "web-frontend",
      platform: "javascript-nextjs",
    });
  });

  test("requires a field to change", async () => {
    const { context } = createMockContext();
    const func = await loadCommand(editCommand);
    await expect(func.call(context, flags, "acme/web")).rejects.toThrow(
      ValidationError,
    );
    expect(updateSpy).not.toHaveBeenCalled();
  });

  test("rejects an unknown platform before calling the API", async () => {
    const { context } = createMockContext();
    const func = await loadCommand(editCommand);
    await expect(
      func.call(context, { ...flags, platform: "pyhton" }, "acme/web"),
    ).rejects.toThrow("Unknown platform 'pyhton'");
    expect(updateSpy).not.toHaveBeenCalled();
  });
});
