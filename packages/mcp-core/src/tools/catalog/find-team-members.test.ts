import { mswServer } from "@sentry/mcp-server-mocks";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { getServerContext } from "../../test-setup.js";
import {
  assertStructuredOnlyResult,
  getStructuredContent,
} from "../../test-utils/structured-content.js";
import { prepareToolParams } from "../catalog-runtime/availability";
import findTeamMembers, {
  findTeamMembersOutputSchema,
} from "./find-team-members.js";

const MEMBERS_URL =
  "https://sentry.io/api/0/teams/sentry-mcp-evals/the-goats/members/";

function member(
  id: number,
  name: string,
  email: string,
  teamRole: string | null = "contributor",
) {
  return {
    id: String(id + 1000),
    email,
    name,
    user: { id: String(id), name, email },
    orgRole: "member",
    pending: false,
    expired: false,
    inviteStatus: "approved",
    teamRole,
    teamSlug: "the-goats",
  };
}

async function callTool(cursor: string | null = null) {
  const context = getServerContext();
  const params = prepareToolParams({
    tool: findTeamMembers,
    params: {
      organizationSlug: "sentry-mcp-evals",
      teamSlug: "the-goats",
      regionUrl: null,
      cursor,
    },
    context,
  }) as Parameters<typeof findTeamMembers.handler>[0];
  const result = await findTeamMembers.handler(params, context);
  assertStructuredOnlyResult(result);
  const structuredContent =
    getStructuredContent<z.infer<typeof findTeamMembersOutputSchema>>(result);
  expect(findTeamMembersOutputSchema.parse(structuredContent)).toEqual(
    structuredContent,
  );
  return structuredContent;
}

describe("find_team_members", () => {
  it("returns team members and skips rows with no user", async () => {
    mswServer.use(
      http.get(MEMBERS_URL, () =>
        HttpResponse.json([
          member(1, "Jane Doe", "jane@example.com", "admin"),
          {
            id: "2000",
            email: "nouser@example.com",
            name: "nouser@example.com",
            user: null,
            orgRole: "member",
            pending: false,
            expired: false,
            inviteStatus: "approved",
            teamRole: null,
            teamSlug: "the-goats",
          },
        ]),
      ),
    );

    expect(await callTool()).toMatchInlineSnapshot(`
      {
        "hasMore": false,
        "members": [
          {
            "actor": "user:1",
            "email": "jane@example.com",
            "name": "Jane Doe",
            "teamRole": "admin",
            "userId": "1",
          },
        ],
        "nextCursor": null,
        "teamSlug": "the-goats",
      }
    `);
  });

  it("returns an empty roster when the team has no members", async () => {
    mswServer.use(http.get(MEMBERS_URL, () => HttpResponse.json([])));

    expect(await callTool()).toMatchObject({
      teamSlug: "the-goats",
      members: [],
      hasMore: false,
      nextCursor: null,
    });
  });

  it("preserves the cursor and reports the next page", async () => {
    mswServer.use(
      http.get(MEMBERS_URL, ({ request }) => {
        expect(new URL(request.url).searchParams.get("cursor")).toBe(
          "previous",
        );
        return HttpResponse.json(
          [member(2, "John Roe", "john@example.com", null)],
          {
            headers: {
              Link: '<https://sentry.io/api/0/teams/sentry-mcp-evals/the-goats/members/?cursor=page-2>; rel="next"; results="true"; cursor="page-2"',
            },
          },
        );
      }),
    );

    const result = await callTool("previous");
    expect(result.members).toEqual([
      {
        userId: "2",
        name: "John Roe",
        email: "john@example.com",
        actor: "user:2",
        teamRole: null,
      },
    ]);
    expect(result).toMatchObject({
      hasMore: true,
      nextCursor: "page-2",
    });
  });
});
