/**
 * Platform Set Command Tests
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { setCommand } from "../../../src/commands/platform/set.js";
import { loadCommand } from "../../helpers.js";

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

// The bundled snapshot stands in for the release registry's platform list.
vi.mock("../../../src/lib/release-registry.js", async () => {
  const { SNAPSHOT_PLATFORM_IDS } =
    await import("../../../src/lib/platform-snapshot.js");
  return { getPlatformIds: async () => [...SNAPSHOT_PLATFORM_IDS] };
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as resolveTarget from "../../../src/lib/resolve-target.js";
import type { Writer } from "../../../src/types/index.js";

function createMockContext() {
  const stdoutWrite = vi.fn<Writer["write"]>(() => true);
  return {
    context: {
      stdout: { write: stdoutWrite },
      stderr: { write: vi.fn<Writer["write"]>(() => true) },
      cwd: "/tmp",
      commandPrefix: ["sentry", "platform"],
    },
    output: () => stdoutWrite.mock.calls.map((c) => c[0]).join(""),
  };
}

const updateSpy = vi.spyOn(apiClient, "updateProject");
const resolveSpy = vi.spyOn(resolveTarget, "resolveProjectBoundTarget");

beforeEach(() => {
  resolveSpy.mockResolvedValue({ org: "acme", project: "web" });
  updateSpy.mockResolvedValue({
    id: "9",
    slug: "web-frontend",
    name: "web-frontend",
    platform: "javascript-nextjs",
  });
});

afterEach(() => {
  updateSpy.mockReset();
  resolveSpy.mockReset();
});

describe("platform set", () => {
  test("sets the platform", async () => {
    const { context, output } = createMockContext();
    const func = await loadCommand(setCommand);
    await func.call(context, { json: true }, "javascript-nextjs", "acme/web");

    expect(updateSpy).toHaveBeenCalledWith("acme", "web", {
      platform: "javascript-nextjs",
    });
    expect(JSON.parse(output())).toMatchObject({
      platform: "javascript-nextjs",
    });
  });

  test("rejects an unknown platform before calling the API", async () => {
    const { context } = createMockContext();
    const func = await loadCommand(setCommand);
    await expect(
      func.call(context, { json: false }, "pyhton", "acme/web"),
    ).rejects.toThrow("Unknown platform 'pyhton'");
    expect(updateSpy).not.toHaveBeenCalled();
  });
});
