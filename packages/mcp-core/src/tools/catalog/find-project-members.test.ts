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
import findProjectMembers, {
  findProjectMembersOutputSchema,
} from "./find-project-members.js";

const MEMBERS_URL =
  "https://sentry.io/api/0/projects/sentry-mcp-evals/cloudflare-mcp/members/";
const TEAMS_URL =
  "https://sentry.io/api/0/projects/sentry-mcp-evals/cloudflare-mcp/teams/";

function member(id: number, name: string, email: string) {
  return {
    id: String(id + 1000),
    email,
    name,
    user: { id: String(id), name, email },
    orgRole: "member",
    pending: false,
    expired: false,
    inviteStatus: "approved",
  };
}

const pendingInvite = {
  id: "2000",
  email: "invited@example.com",
  name: "invited@example.com",
  user: null,
  orgRole: "member",
  pending: true,
  expired: false,
  inviteStatus: "approved",
};

async function callTool(query: string | null = null) {
  const context = getServerContext();
  const params = prepareToolParams({
    tool: findProjectMembers,
    params: {
      organizationSlug: "sentry-mcp-evals",
      projectSlug: "cloudflare-mcp",
      regionUrl: null,
      query,
    },
    context,
  }) as Parameters<typeof findProjectMembers.handler>[0];
  const result = await findProjectMembers.handler(params, context);
  assertStructuredOnlyResult(result);
  const structuredContent =
    getStructuredContent<z.infer<typeof findProjectMembersOutputSchema>>(
      result,
    );
  expect(findProjectMembersOutputSchema.parse(structuredContent)).toEqual(
    structuredContent,
  );
  return structuredContent;
}

describe("find_project_members", () => {
  it("returns assignable members and teams, skipping pending invites", async () => {
    mswServer.use(
      http.get(MEMBERS_URL, () =>
        HttpResponse.json([
          member(1, "Jane Doe", "jane@example.com"),
          pendingInvite,
        ]),
      ),
      http.get(TEAMS_URL, () =>
        HttpResponse.json([
          { id: "4509106740854784", slug: "the-goats", name: "The Goats" },
        ]),
      ),
    );

    expect(await callTool()).toMatchInlineSnapshot(`
      {
        "members": [
          {
            "actor": "user:1",
            "email": "jane@example.com",
            "name": "Jane Doe",
            "userId": "1",
          },
        ],
        "omittedMembers": 0,
        "teams": [
          {
            "actor": "team:4509106740854784",
            "id": "4509106740854784",
            "slug": "the-goats",
          },
        ],
      }
    `);
  });

  it("filters members by email and teams by slug, ignoring case", async () => {
    mswServer.use(
      http.get(MEMBERS_URL, () =>
        HttpResponse.json([
          member(1, "Jane Doe", "jane@example.com"),
          member(2, "John Roe", "john@example.com"),
        ]),
      ),
      http.get(TEAMS_URL, () =>
        HttpResponse.json([
          { id: "1", slug: "backend", name: "Backend" },
          { id: "2", slug: "jane-squad", name: "Jane Squad" },
        ]),
      ),
    );

    const result = await callTool("JANE@example.com");
    expect(result.members.map((m) => m.userId)).toEqual(["1"]);
    expect(result.teams).toEqual([]);

    const byTeam = await callTool("Jane");
    expect(byTeam.members.map((m) => m.userId)).toEqual(["1"]);
    expect(byTeam.teams.map((t) => t.slug)).toEqual(["jane-squad"]);
  });

  it("caps members and reports how many it left out", async () => {
    mswServer.use(
      http.get(MEMBERS_URL, () =>
        HttpResponse.json(
          Array.from({ length: 105 }, (_, index) =>
            member(
              index + 1,
              `User ${index + 1}`,
              `user${index + 1}@example.com`,
            ),
          ),
        ),
      ),
      http.get(TEAMS_URL, () => HttpResponse.json([])),
    );

    const result = await callTool();
    expect(result.members).toHaveLength(100);
    expect(result.omittedMembers).toBe(5);
  });
});
