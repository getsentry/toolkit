/**
 * Project Team Add/Remove Command Tests
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { addCommand } from "../../../../src/commands/project/team/add.js";
import { removeCommand } from "../../../../src/commands/project/team/remove.js";
import { loadCommand } from "../../../helpers.js";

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
import type { Writer } from "../../../../src/types/index.js";

const frontend = { id: "10", slug: "frontend", name: "Frontend" };
const platform = { id: "11", slug: "platform", name: "Platform" };

function createMockContext(command: string) {
  const stdoutWrite = vi.fn<Writer["write"]>(() => true);
  return {
    context: {
      stdout: { write: stdoutWrite },
      stderr: { write: vi.fn<Writer["write"]>(() => true) },
      cwd: "/tmp",
      commandPrefix: ["sentry", "project", "team", command],
    },
    output: () => stdoutWrite.mock.calls.map((c) => c[0]).join(""),
  };
}

describe("project team", () => {
  const listSpy = vi.spyOn(apiClient, "listProjectTeams");
  const addSpy = vi.spyOn(apiClient, "addTeamToProject");
  const removeSpy = vi.spyOn(apiClient, "removeTeamFromProject");
  const resolveSpy = vi.spyOn(resolveTarget, "resolveProjectBoundTarget");

  beforeEach(() => {
    resolveSpy.mockResolvedValue({ org: "acme", project: "web" });
    listSpy.mockResolvedValue([frontend]);
    addSpy.mockResolvedValue([frontend, platform]);
    removeSpy.mockResolvedValue([platform]);
  });

  afterEach(() => {
    listSpy.mockReset();
    addSpy.mockReset();
    removeSpy.mockReset();
    resolveSpy.mockReset();
  });

  describe("add", () => {
    const flags = { "dry-run": false, json: true };

    test("gives the team access and returns the teams after", async () => {
      const { context, output } = createMockContext("add");
      const func = await loadCommand(addCommand);
      await func.call(context, flags, "acme/web", "platform");

      expect(addSpy).toHaveBeenCalledWith("acme", "web", "platform");
      expect(JSON.parse(output())).toEqual({
        org: "acme",
        project: "web",
        team: "platform",
        changed: true,
        teams: [frontend, platform],
      });
    });

    test("does nothing when the team already has access", async () => {
      const { context, output } = createMockContext("add");
      const func = await loadCommand(addCommand);
      await func.call(context, flags, "acme/web", "frontend");

      expect(addSpy).not.toHaveBeenCalled();
      expect(JSON.parse(output())).toMatchObject({
        changed: false,
        teams: [frontend],
      });
    });

    test("dry-run changes nothing", async () => {
      const { context, output } = createMockContext("add");
      const func = await loadCommand(addCommand);
      await func.call(
        context,
        { ...flags, json: false, "dry-run": true },
        "acme/web",
        "platform",
      );

      expect(addSpy).not.toHaveBeenCalled();
      expect(output()).toContain("Would give team platform access");
    });
  });

  describe("remove", () => {
    const flags = { yes: true, force: false, "dry-run": false, json: true };

    beforeEach(() => {
      listSpy.mockResolvedValue([frontend, platform]);
    });

    test("removes the team's access and returns the teams after", async () => {
      const { context, output } = createMockContext("remove");
      const func = await loadCommand(removeCommand);
      await func.call(context, flags, "acme/web", "frontend");

      expect(removeSpy).toHaveBeenCalledWith("acme", "web", "frontend");
      expect(JSON.parse(output())).toEqual({
        org: "acme",
        project: "web",
        team: "frontend",
        changed: true,
        teams: [platform],
      });
    });

    test("refuses a team without access", async () => {
      const { context } = createMockContext("remove");
      const func = await loadCommand(removeCommand);
      await expect(
        func.call(context, flags, "acme/web", "mobile"),
      ).rejects.toThrow("Team 'mobile' has no access to acme/web");
      expect(removeSpy).not.toHaveBeenCalled();
    });

    test("refuses the project's last team", async () => {
      listSpy.mockResolvedValue([frontend]);
      const { context } = createMockContext("remove");
      const func = await loadCommand(removeCommand);
      await expect(
        func.call(context, flags, "acme/web", "frontend"),
      ).rejects.toThrow(ValidationError);
      expect(removeSpy).not.toHaveBeenCalled();
    });

    test("refuses non-interactive runs without --yes", async () => {
      const { context } = createMockContext("remove");
      const func = await loadCommand(removeCommand);
      await expect(
        func.call(context, { ...flags, yes: false }, "acme/web", "frontend"),
      ).rejects.toThrow("non-interactive mode");
      expect(removeSpy).not.toHaveBeenCalled();
    });

    test("dry-run changes nothing", async () => {
      const { context, output } = createMockContext("remove");
      const func = await loadCommand(removeCommand);
      await func.call(
        context,
        { ...flags, yes: false, "dry-run": true },
        "acme/web",
        "frontend",
      );

      expect(removeSpy).not.toHaveBeenCalled();
      expect(JSON.parse(output())).toMatchObject({
        dryRun: true,
        changed: false,
      });
    });
  });
});
