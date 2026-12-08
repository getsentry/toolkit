/**
 * Project Members Command Tests
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { membersCommand } from "../../../src/commands/project/members.js";
import { loadCommand } from "../../helpers.js";

vi.mock("../../../src/lib/api-client.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/api-client.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as apiClient from "../../../src/lib/api-client.js";
import type { ProjectMember } from "../../../src/lib/api-client.js";

vi.mock("../../../src/lib/resolve-target.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/resolve-target.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as resolveTarget from "../../../src/lib/resolve-target.js";
import type { Writer } from "../../../src/types/index.js";

const flags = { json: true, limit: 100 };

function member(id: string, name: string, email: string): ProjectMember {
  return {
    id: `m${id}`,
    name,
    email,
    orgRole: "member",
    user: { id, name, email },
  } as ProjectMember;
}

function createMockContext() {
  const stdoutWrite = vi.fn<Writer["write"]>(() => true);
  return {
    context: {
      stdout: { write: stdoutWrite },
      stderr: { write: vi.fn<Writer["write"]>(() => true) },
      cwd: "/tmp",
      commandPrefix: ["sentry", "project", "members"],
    },
    output: () => stdoutWrite.mock.calls.map((c) => c[0]).join(""),
  };
}

describe("project members", () => {
  const membersSpy = vi.spyOn(apiClient, "listProjectMembers");
  const teamsSpy = vi.spyOn(apiClient, "listProjectTeams");
  const resolveSpy = vi.spyOn(resolveTarget, "resolveProjectBoundTarget");

  beforeEach(() => {
    resolveSpy.mockResolvedValue({ org: "acme", project: "web" });
    membersSpy.mockResolvedValue([
      member("1", "Jane Doe", "jane@example.com"),
      member("2", "John Roe", "john@example.com"),
      // A pending invite has no user, though the spec says it always has one.
      {
        ...member("3", "", "invitee@example.com"),
        user: null,
      },
    ]);
    teamsSpy.mockResolvedValue([
      { id: "10", slug: "frontend", name: "Frontend" },
      { id: "11", slug: "platform", name: "Platform" },
    ]);
  });

  afterEach(() => {
    membersSpy.mockReset();
    teamsSpy.mockReset();
    resolveSpy.mockReset();
  });

  test("lists assignable members and teams with their actors", async () => {
    const { context, output } = createMockContext();
    const func = await loadCommand(membersCommand);
    await func.call(context, flags, "acme/web");

    expect(membersSpy).toHaveBeenCalledWith("acme", "web");
    expect(teamsSpy).toHaveBeenCalledWith("acme", "web");
    expect(JSON.parse(output())).toEqual({
      org: "acme",
      project: "web",
      members: [
        {
          userId: "1",
          name: "Jane Doe",
          email: "jane@example.com",
          role: "member",
          actor: "user:1",
        },
        {
          userId: "2",
          name: "John Roe",
          email: "john@example.com",
          role: "member",
          actor: "user:2",
        },
      ],
      omittedMembers: 0,
      teams: [
        { id: "10", slug: "frontend", name: "Frontend", actor: "team:10" },
        { id: "11", slug: "platform", name: "Platform", actor: "team:11" },
      ],
    });
  });

  test("--query filters members and teams case-insensitively", async () => {
    const { context, output } = createMockContext();
    const func = await loadCommand(membersCommand);
    await func.call(context, { ...flags, query: "JANE" }, "acme/web");

    const result = JSON.parse(output());
    expect(result.members.map((m: { userId: string }) => m.userId)).toEqual([
      "1",
    ]);
    expect(result.teams).toEqual([]);
  });

  test("--limit counts the members it leaves out", async () => {
    const { context, output } = createMockContext();
    const func = await loadCommand(membersCommand);
    await func.call(context, { ...flags, limit: 1 }, "acme/web");

    const result = JSON.parse(output());
    expect(result.members).toHaveLength(1);
    expect(result.omittedMembers).toBe(1);
  });

  test("human output shows both tables", async () => {
    const { context, output } = createMockContext();
    const func = await loadCommand(membersCommand);
    await func.call(context, { ...flags, json: false }, "acme/web");

    const text = output();
    expect(text).toContain("Members of acme/web");
    expect(text).toContain("jane@example.com");
    expect(text).toContain("user:1");
    expect(text).toContain("Teams with access to acme/web");
    expect(text).toContain("team:10");
  });
});
