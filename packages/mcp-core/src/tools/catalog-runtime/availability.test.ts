import { getClient } from "@sentry/core";
import { describe, expect, it, vi } from "vitest";
import type { Skill } from "../../skills";
import { getServerContext } from "../../test-setup";
import type { Distribution, ServerContext } from "../../types";
import addTeamToProject from "../catalog/add-team-to-project";
import catalogTools from "../catalog";
import createProject from "../catalog/create-project";
import removeTeamFromProject from "../catalog/remove-team-from-project";
import updateProject from "../catalog/update-project";
import { EXPOSE_ALL_TOOLS } from "../exposure";
import {
  getFilteredInputSchema,
  getToolsForMcpRegistration,
  getSearchableTools,
  prepareToolParams,
} from "./availability";

vi.mock("@sentry/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@sentry/core")>();
  return { ...actual, getClient: vi.fn(actual.getClient) };
});

function getProjectManagementContext(
  constraints: Partial<ServerContext["constraints"]> = {},
): ServerContext {
  return getServerContext({
    grantedSkills: new Set<Skill>(["project-management"]),
    constraints,
  });
}

function getSearchableToolNames(context: ServerContext): string[] {
  return getSearchableTools({
    tools: catalogTools,
    context,
    experimentalMode: false,
    useDefaultSurfacePolicy: true,
  }).map(({ tool }) => tool.name);
}

describe("catalog availability", () => {
  it("keeps project-management tools skill-gated and direct only with EXPOSE_ALL_TOOLS", () => {
    const inspectContext = getServerContext({
      grantedSkills: new Set<Skill>(["inspect"]),
    });
    const inspectToolNames = getSearchableToolNames(inspectContext);

    expect(inspectToolNames).not.toEqual(
      expect.arrayContaining([
        "create_project",
        "update_project",
        "add_team_to_project",
        "remove_team_from_project",
      ]),
    );

    const projectManagementContext = getProjectManagementContext();
    const directToolNames = getToolsForMcpRegistration({
      tools: catalogTools,
      context: projectManagementContext,
      experimentalMode: false,
      useDefaultSurfacePolicy: true,
    }).map(({ tool }) => tool.name);

    const projectManagementToolNames = expect.arrayContaining([
      "create_project",
      "update_project",
      "add_team_to_project",
      "remove_team_from_project",
    ]);
    if (EXPOSE_ALL_TOOLS) {
      expect(directToolNames).toEqual(projectManagementToolNames);
    } else {
      expect(directToolNames).not.toEqual(projectManagementToolNames);
    }
    expect(getSearchableToolNames(projectManagementContext)).toEqual(
      expect.arrayContaining([
        "create_project",
        "update_project",
        "add_team_to_project",
        "remove_team_from_project",
      ]),
    );
  });

  it("shows submit_feedback_to_sentry_team only when Sentry telemetry has a DSN", () => {
    const context = getServerContext({
      grantedSkills: new Set<Skill>(["inspect"]),
    });

    vi.mocked(getClient).mockReturnValueOnce(undefined);
    expect(getSearchableToolNames(context)).not.toContain(
      "submit_feedback_to_sentry_team",
    );

    vi.mocked(getClient).mockReturnValueOnce({
      getDsn: () => ({ host: "o1.ingest.sentry.io" }),
    } as unknown as ReturnType<typeof getClient>);
    expect(getSearchableToolNames(context)).toContain(
      "submit_feedback_to_sentry_team",
    );
  });

  it("serves a tool with distributions only in those distributions", () => {
    const tools = {
      update_project: { ...updateProject, distributions: ["cli"] as const },
    };
    const namesIn = (distribution?: Distribution) => {
      const context = getProjectManagementContext();
      return getSearchableTools({
        tools,
        context: distribution ? { ...context, distribution } : context,
        experimentalMode: false,
        useDefaultSurfacePolicy: false,
      }).map(({ tool }) => tool.name);
    };

    expect(namesIn("cli")).toEqual(["update_project"]);
    expect(namesIn("stdio")).toEqual([]);
    expect(namesIn("cloud")).toEqual([]);
    expect(namesIn()).toEqual([]);
  });

  it("hides create_project from project-scoped project-management sessions", () => {
    const context = getProjectManagementContext({
      organizationSlug: "my-org",
      projectSlug: "my-project",
    });

    expect(getSearchableToolNames(context)).toEqual(
      expect.arrayContaining([
        "update_project",
        "add_team_to_project",
        "remove_team_from_project",
      ]),
    );
    expect(getSearchableToolNames(context)).not.toContain("create_project");
  });

  it("lists the inbox tools only in experimental, org-wide sessions", () => {
    const toolNames = (
      constraints: Partial<ServerContext["constraints"]>,
      experimentalMode: boolean,
    ) =>
      getSearchableTools({
        tools: catalogTools,
        context: getServerContext({
          grantedSkills: new Set<Skill>(["triage"]),
          constraints,
        }),
        experimentalMode,
        useDefaultSurfacePolicy: true,
      }).map(({ tool }) => tool.name);
    const inboxTools = ["find_inbox_items"];

    expect(toolNames({ organizationSlug: "my-org" }, true)).toEqual(
      expect.arrayContaining(inboxTools),
    );
    for (const name of inboxTools) {
      expect(toolNames({ organizationSlug: "my-org" }, false)).not.toContain(
        name,
      );
      // The inbox spans every project, so a project scope cannot hold it.
      expect(
        toolNames(
          { organizationSlug: "my-org", projectSlug: "my-project" },
          true,
        ),
      ).not.toContain(name);
    }
  });

  it("hides a tool when the scoped organization lacks one of its requiredFeatures", () => {
    const toolNames = (constraints: Partial<ServerContext["constraints"]>) =>
      getSearchableTools({
        tools: catalogTools,
        context: getServerContext({
          grantedSkills: new Set<Skill>(["inspect"]),
          constraints,
        }),
        experimentalMode: false,
        useDefaultSurfacePolicy: true,
      }).map(({ tool }) => tool.name);

    expect(
      toolNames({
        organizationSlug: "my-org",
        organizationFeatures: ["investigations"],
      }),
    ).toContain("get_investigation");
    expect(
      toolNames({ organizationSlug: "my-org", organizationFeatures: [] }),
    ).not.toContain("get_investigation");
    // Unknown flags, such as an unscoped session, keep the tool listed and
    // leave the decision to Sentry's API.
    expect(toolNames({ organizationFeatures: null })).toContain(
      "get_investigation",
    );
    expect(toolNames({ organizationSlug: "my-org" })).toContain(
      "get_investigation",
    );
    // Investigations span every project, so a project scope cannot hold them.
    expect(
      toolNames({
        organizationSlug: "my-org",
        projectSlug: "my-project",
        organizationFeatures: ["investigations"],
      }),
    ).not.toContain("get_investigation");
  });

  it("injects organization constraints for project creation", () => {
    const context = getProjectManagementContext({
      organizationSlug: "my-org",
    });

    expect(getFilteredInputSchema(createProject, context)).not.toHaveProperty(
      "organizationSlug",
    );
    expect(
      prepareToolParams({
        tool: createProject,
        params: {
          organizationSlug: "other-org",
          teamSlug: "my-team",
          name: "My Project",
          slug: null,
          platform: null,
          regionUrl: null,
        },
        context,
      }),
    ).toMatchObject({
      organizationSlug: "my-org",
      teamSlug: "my-team",
    });
  });

  it("injects project constraints for project update and team access tools", () => {
    const context = getProjectManagementContext({
      organizationSlug: "my-org",
      projectSlug: "my-project",
    });

    for (const tool of [
      updateProject,
      addTeamToProject,
      removeTeamFromProject,
    ]) {
      expect(getFilteredInputSchema(tool, context)).not.toHaveProperty(
        "organizationSlug",
      );
      expect(getFilteredInputSchema(tool, context)).not.toHaveProperty(
        "projectSlug",
      );
    }

    expect(
      prepareToolParams({
        tool: updateProject,
        params: {
          organizationSlug: "other-org",
          projectSlug: "other-project",
          name: "Updated Project",
          slug: null,
          platform: null,
          regionUrl: null,
        },
        context,
      }),
    ).toMatchObject({
      organizationSlug: "my-org",
      projectSlug: "my-project",
      name: "Updated Project",
    });

    for (const tool of [addTeamToProject, removeTeamFromProject]) {
      expect(
        prepareToolParams({
          tool,
          params: {
            organizationSlug: "other-org",
            projectSlug: "other-project",
            teamSlug: "my-team",
            regionUrl: null,
          },
          context,
        }),
      ).toMatchObject({
        organizationSlug: "my-org",
        projectSlug: "my-project",
        teamSlug: "my-team",
      });
    }
  });
});
