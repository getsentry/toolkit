/**
 * Team Create Command Tests
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createCommand } from "../../../src/commands/team/create.js";
import { loadCommand } from "../../helpers.js";

vi.mock("../../../src/lib/api-client.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/api-client.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as apiClient from "../../../src/lib/api-client.js";
import { ApiError, CliError } from "../../../src/lib/errors.js";

vi.mock("../../../src/lib/resolve-target.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/resolve-target.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as resolveTarget from "../../../src/lib/resolve-target.js";
import type { Writer } from "../../../src/types/index.js";

const flags = { "dry-run": false, json: false };

function createMockContext() {
  const stdoutWrite = vi.fn<Writer["write"]>(() => true);
  return {
    context: {
      stdout: { write: stdoutWrite },
      stderr: { write: vi.fn<Writer["write"]>(() => true) },
      cwd: "/tmp",
    },
    output: () => stdoutWrite.mock.calls.map((c) => c[0]).join(""),
  };
}

describe("team create", () => {
  const createTeamSpy = vi.spyOn(apiClient, "createTeam");
  const resolveOrgSpy = vi.spyOn(resolveTarget, "resolveOrg");

  beforeEach(() => {
    createTeamSpy.mockResolvedValue({
      id: "42",
      slug: "backend",
      name: "Backend Team",
    });
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });
  });

  afterEach(() => {
    createTeamSpy.mockReset();
    resolveOrgSpy.mockReset();
  });

  test("creates a team in the explicit org with a name", async () => {
    const { context, output } = createMockContext();
    const func = await loadCommand(createCommand);
    await func.call(
      context,
      { ...flags, name: "Backend Team" },
      "my-org/backend",
    );

    expect(resolveOrgSpy).toHaveBeenCalledWith({ org: "my-org", cwd: "/tmp" });
    expect(createTeamSpy).toHaveBeenCalledWith(
      "my-org",
      "backend",
      "Backend Team",
    );
    expect(output()).toContain("Created team backend in my-org");
  });

  test("JSON output is the team with its org", async () => {
    const { context, output } = createMockContext();
    const func = await loadCommand(createCommand);
    await func.call(context, { ...flags, json: true }, "backend");

    expect(resolveOrgSpy).toHaveBeenCalledWith({ org: undefined, cwd: "/tmp" });
    expect(createTeamSpy).toHaveBeenCalledWith("my-org", "backend", undefined);
    expect(JSON.parse(output())).toEqual({
      id: "42",
      slug: "backend",
      name: "Backend Team",
      orgSlug: "my-org",
    });
  });

  test("dry-run creates nothing", async () => {
    const { context, output } = createMockContext();
    const func = await loadCommand(createCommand);
    await func.call(
      context,
      { ...flags, json: true, "dry-run": true },
      "my-org/backend",
    );

    expect(createTeamSpy).not.toHaveBeenCalled();
    expect(JSON.parse(output())).toEqual({
      dryRun: true,
      orgSlug: "my-org",
      slug: "backend",
      name: "backend",
    });
  });

  test("explains a slug conflict", async () => {
    createTeamSpy.mockRejectedValue(new ApiError("Conflict", 409));
    const { context } = createMockContext();
    const func = await loadCommand(createCommand);

    const error = await func
      .call(context, flags, "my-org/backend")
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).message).toContain(
      "A team with the slug 'backend' already exists in my-org",
    );
  });
});
