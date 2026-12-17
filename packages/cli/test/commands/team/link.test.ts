/**
 * Team Link/Unlink Command Tests
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { linkCommand } from "../../../src/commands/team/link.js";
import { unlinkCommand } from "../../../src/commands/team/unlink.js";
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

const frontend = { id: "10", slug: "frontend", name: "Frontend" };
const platform = { id: "11", slug: "platform", name: "Platform" };

function createMockContext(command: string) {
  const stdoutWrite = vi.fn<Writer["write"]>(() => true);
  return {
    context: {
      stdout: { write: stdoutWrite },
      stderr: { write: vi.fn<Writer["write"]>(() => true) },
      cwd: "/tmp",
      commandPrefix: ["sentry", "team", command],
    },
    output: () => stdoutWrite.mock.calls.map((c) => c[0]).join(""),
  };
}

describe("team link and unlink", () => {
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

  describe("link", () => {
    test("gives the team access with one request", async () => {
      const { context, output } = createMockContext("link");
      const func = await loadCommand(linkCommand);
      await func.call(context, { json: true }, "platform", "acme/web");

      expect(addSpy).toHaveBeenCalledWith("acme", "web", "platform");
      expect(listSpy).not.toHaveBeenCalled();
      expect(JSON.parse(output())).toEqual({
        org: "acme",
        project: "web",
        team: "platform",
        teams: [frontend, platform],
      });
    });

    test("human output lists the teams with access", async () => {
      const { context, output } = createMockContext("link");
      const func = await loadCommand(linkCommand);
      await func.call(context, { json: false }, "platform", "acme/web");

      expect(output()).toContain("Gave team platform access");
      expect(output()).toContain("Teams with access: frontend, platform");
    });
  });

  describe("unlink", () => {
    const flags = { yes: true, force: false, "dry-run": false, json: true };

    beforeEach(() => {
      listSpy.mockResolvedValue([frontend, platform]);
    });

    test("removes the team's access and returns the teams after", async () => {
      const { context, output } = createMockContext("unlink");
      const func = await loadCommand(unlinkCommand);
      await func.call(context, flags, "frontend", "acme/web");

      expect(removeSpy).toHaveBeenCalledWith("acme", "web", "frontend");
      expect(JSON.parse(output())).toEqual({
        org: "acme",
        project: "web",
        team: "frontend",
        teams: [platform],
      });
    });

    test("refuses a team without access", async () => {
      const { context } = createMockContext("unlink");
      const func = await loadCommand(unlinkCommand);
      await expect(
        func.call(context, flags, "mobile", "acme/web"),
      ).rejects.toThrow("Team 'mobile' has no access to acme/web");
      expect(removeSpy).not.toHaveBeenCalled();
    });

    test("refuses the project's last team", async () => {
      listSpy.mockResolvedValue([frontend]);
      const { context } = createMockContext("unlink");
      const func = await loadCommand(unlinkCommand);
      await expect(
        func.call(context, flags, "frontend", "acme/web"),
      ).rejects.toThrow(ValidationError);
      expect(removeSpy).not.toHaveBeenCalled();
    });

    test("refuses non-interactive runs without --yes", async () => {
      const { context } = createMockContext("unlink");
      const func = await loadCommand(unlinkCommand);
      await expect(
        func.call(context, { ...flags, yes: false }, "frontend", "acme/web"),
      ).rejects.toThrow("non-interactive mode");
      expect(removeSpy).not.toHaveBeenCalled();
    });

    test("dry-run changes nothing", async () => {
      const { context, output } = createMockContext("unlink");
      const func = await loadCommand(unlinkCommand);
      await func.call(
        context,
        { ...flags, yes: false, "dry-run": true },
        "frontend",
        "acme/web",
      );

      expect(removeSpy).not.toHaveBeenCalled();
      expect(JSON.parse(output())).toMatchObject({
        dryRun: true,
      });
    });
  });
});
