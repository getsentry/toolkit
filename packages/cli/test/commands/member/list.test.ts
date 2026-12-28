/**
 * Member List Command Tests
 *
 * The org-list framework is covered by the team list tests; these cover
 * what `member list` plugs into it.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { listCommand } from "../../../src/commands/member/list.js";

vi.mock("../../../src/lib/api-client.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/api-client.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for vi.mocked access
import * as apiClient from "../../../src/lib/api-client.js";
import type { SentryMember } from "../../../src/lib/api-client.js";
import { DEFAULT_SENTRY_URL } from "../../../src/lib/constants.js";
import { setOrgRegion } from "../../../src/lib/db/regions.js";
import type { Writer } from "../../../src/types/index.js";
import { loadCommand } from "../../helpers.js";

function member(
  id: string,
  name: string,
  extra: Partial<SentryMember> = {},
): SentryMember {
  return {
    id,
    name,
    email: `${name.toLowerCase()}@example.com`,
    orgRole: "member",
    pending: false,
    ...extra,
  } as SentryMember;
}

const members = [
  member("1", "Jane", { orgRole: "owner" }),
  member("2", "Sam", { pending: true }),
];

async function run(
  json: boolean,
  target: string,
  extra: { teams?: boolean; fields?: string[] } = {},
): Promise<string> {
  const stdoutWrite = vi.fn<Writer["write"]>(() => true);
  const context = {
    stdout: { write: stdoutWrite, isTTY: true },
    stderr: { write: vi.fn<Writer["write"]>(() => true) },
    cwd: "/tmp",
  };
  const func = await loadCommand(listCommand);
  await func.call(context, { limit: 30, json, teams: false, ...extra }, target);
  return stdoutWrite.mock.calls.map((c) => c[0]).join("");
}

describe("member list", () => {
  const listProjectMembersSpy = vi.mocked(apiClient.listProjectMembers);
  const listMembersPaginatedSpy = vi.mocked(apiClient.listMembersPaginated);
  const getMemberTeamsSpy = vi.mocked(apiClient.getMemberTeams);

  beforeEach(() => {
    setOrgRegion("my-org", DEFAULT_SENTRY_URL);
  });

  afterEach(() => {
    listProjectMembersSpy.mockReset();
    listMembersPaginatedSpy.mockReset();
    getMemberTeamsSpy.mockReset();
  });

  test("<org>/<project> lists the members of the project's teams", async () => {
    listProjectMembersSpy.mockResolvedValue(members);

    const parsed = JSON.parse(await run(true, "my-org/web"));

    expect(listProjectMembersSpy).toHaveBeenCalledWith("my-org", "web");
    expect(listMembersPaginatedSpy).not.toHaveBeenCalled();
    expect(getMemberTeamsSpy).not.toHaveBeenCalled();
    expect(parsed).toEqual([
      expect.objectContaining({ email: "jane@example.com", orgSlug: "my-org" }),
      expect.objectContaining({ email: "sam@example.com", orgSlug: "my-org" }),
    ]);
  });

  test("<org>/ lists a page of the org's members", async () => {
    listMembersPaginatedSpy.mockResolvedValue({ data: members });

    const parsed = JSON.parse(await run(true, "my-org/"));

    expect(parsed).toMatchObject({ hasMore: false });
    expect(parsed.data).toHaveLength(2);
  });

  test("human output marks pending invites", async () => {
    listMembersPaginatedSpy.mockResolvedValue({ data: members });

    const output = await run(false, "my-org/");

    expect(output).toContain("EMAIL");
    expect(output).toContain("jane@example.com");
    expect(output).toContain("owner");
    expect(output).toContain("member (invited)");
  });

  test("a glob lets the server narrow members by name or email", async () => {
    listMembersPaginatedSpy.mockResolvedValue({ data: members });

    const parsed = JSON.parse(await run(true, "my-org/jan*"));

    expect(listMembersPaginatedSpy).toHaveBeenCalledWith(
      "my-org",
      expect.objectContaining({ query: "jan" }),
    );
    const items: SentryMember[] = Array.isArray(parsed) ? parsed : parsed.data;
    expect(items.map((m) => m.name)).toEqual(["Jane"]);
  });

  test("--teams adds each member's teams as a column", async () => {
    listProjectMembersSpy.mockResolvedValue(members);
    getMemberTeamsSpy.mockImplementation(async (_org, id) =>
      id === "1" ? ["frontend", "platform"] : ["frontend"],
    );

    const output = await run(false, "my-org/web", { teams: true });

    expect(getMemberTeamsSpy).toHaveBeenCalledWith("my-org", "1");
    expect(getMemberTeamsSpy).toHaveBeenCalledWith("my-org", "2");
    expect(output).toContain("TEAMS");
    expect(output).toContain("frontend, platform");
  });

  test("--fields teams fetches teams without --teams", async () => {
    listProjectMembersSpy.mockResolvedValue(members);
    getMemberTeamsSpy.mockResolvedValue(["frontend"]);

    const parsed = JSON.parse(
      await run(true, "my-org/web", { fields: ["email", "teams"] }),
    );

    expect(parsed).toEqual([
      { email: "jane@example.com", teams: ["frontend"] },
      { email: "sam@example.com", teams: ["frontend"] },
    ]);
  });

  test("a member whose teams can't be read is listed without them", async () => {
    listProjectMembersSpy.mockResolvedValue(members);
    getMemberTeamsSpy.mockImplementation(async (_org, id) => {
      if (id === "2") {
        throw new Error("Forbidden");
      }
      return ["frontend"];
    });

    const parsed = JSON.parse(await run(true, "my-org/web", { teams: true }));

    expect(parsed[0].teams).toEqual(["frontend"]);
    expect(parsed[1]).not.toHaveProperty("teams");
  });
});
