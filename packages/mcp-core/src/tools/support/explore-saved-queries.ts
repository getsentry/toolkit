import { z } from "zod";
import type { Project, SentryApiService } from "../../api-client";
import {
  exploreSavedQueryDefinition,
  exploreSavedQueryResponse,
} from "../../api-client/explore-saved-query";
import { UserInputError } from "../../errors";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { structuredResult } from "../../internal/tool-helpers/results";
import {
  ParamOrganizationSlug,
  ParamProjectSlug,
  ParamRegionUrl,
} from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import type { ServerContext } from "../../types";
import { isNumericId } from "../../utils/slug-validation";
import { assertProjectConstraintEvidence } from "../catalog/support/project-constraints";

export const savedQueryTarget = {
  organizationSlug: ParamOrganizationSlug,
  regionUrl: ParamRegionUrl.nullable().default(null),
};

export const savedQueryId = z
  .string()
  .regex(/^[1-9]\d*$/)
  .describe("Numeric Explore saved query ID.");

const projectFilter = z
  .discriminatedUnion("scope", [
    z.strictObject({ scope: z.literal("all") }),
    z.strictObject({ scope: z.literal("my") }),
    z.strictObject({
      scope: z.literal("selected"),
      projectSlugs: z
        .array(
          ParamProjectSlug.refine(
            (slug) => !isNumericId(slug),
            "Use a project slug.",
          ),
        )
        .min(1),
    }),
  ])
  .describe(
    "Select All Projects, My Projects, or specific projects by slug. On create, omit for My Projects or the active session project.",
  );

type ProjectFilter = z.infer<typeof projectFilter>;

export const savedQueryDefinition = exploreSavedQueryDefinition
  .omit({ projects: true })
  .extend({
    projectFilter: projectFilter.optional(),
  });

const savedQuerySchema = exploreSavedQueryResponse
  .omit({ projects: true })
  .extend({
    projectFilter,
    savedQueriesUrl: z
      .string()
      .describe(
        "Sentry's Saved Queries page filtered by the saved query name. Open the matching query there.",
      ),
  });

/**
 * Sentry stores any combination, but can't serialize a lone `start` or `end`,
 * and Explore ignores `start` and `end` whenever `statsPeriod` is set.
 */
export function assertTimeRange({
  statsPeriod,
  start,
  end,
}: {
  statsPeriod?: string | null | undefined;
  start?: string | null | undefined;
  end?: string | null | undefined;
}) {
  if ((start == null) !== (end == null)) {
    throw new UserInputError(
      "Set start and end together, or clear both with null.",
    );
  }
  if (statsPeriod != null && start != null) {
    throw new UserInputError("Set either statsPeriod or start and end.");
  }
}

export const savedQueryOutputSchema = z.object({
  savedQuery: savedQuerySchema,
});

export function savedQueryResult(
  api: SentryApiService,
  organizationSlug: string,
  savedQuery: z.infer<typeof exploreSavedQueryResponse>,
  projects: ProjectFilter,
) {
  const { projects: _, ...definition } = savedQuery;
  return structuredResult<z.output<typeof savedQueryOutputSchema>>({
    savedQuery: {
      ...definition,
      projectFilter: projects,
      savedQueriesUrl: api.getExploreSavedQueriesUrl(
        organizationSlug,
        savedQuery.name,
      ),
    },
  });
}

export async function resolveSavedQueryTarget(
  {
    organizationSlug,
    regionUrl,
  }: { organizationSlug: string; regionUrl: string | null },
  context: ServerContext,
) {
  const api = apiServiceFromContext(context, {
    regionUrl: regionUrl ?? undefined,
  });
  const scopedProjectSlug = context.constraints.projectSlug;
  setTargetTagsAndAttributes({
    organizationSlug,
    projectSlug: scopedProjectSlug ?? undefined,
  });
  const projects = new Map<string, Project>();
  async function getProject(projectSlugOrId: string) {
    const cached = projects.get(projectSlugOrId);
    if (cached) return cached;
    const project = await api.getProject({ organizationSlug, projectSlugOrId });
    projects.set(String(project.id), project);
    projects.set(project.slug, project);
    return project;
  }
  const project = scopedProjectSlug
    ? await getProject(scopedProjectSlug)
    : null;
  const projectId = project
    ? z.int().positive().parse(Number(project.id))
    : undefined;

  return {
    api,
    resolveProjectIds: async (filter: ProjectFilter): Promise<number[]> => {
      if (filter.scope === "all") return [-1];
      if (filter.scope === "my") return [];
      return await Promise.all(
        [...new Set(filter.projectSlugs)].map(async (slug) => {
          const { id } = await getProject(slug);
          return z.int().positive().parse(Number(id));
        }),
      );
    },
    resolveProjectFilter: async (ids: number[]): Promise<ProjectFilter> => {
      if (ids.length === 0) return { scope: "my" };
      if (ids.length === 1 && ids[0] === -1) return { scope: "all" };
      const projectSlugs = await Promise.all(
        ids.map(async (id) => (await getProject(String(id))).slug),
      );
      return { scope: "selected", projectSlugs };
    },
    projectId,
    assertProjectScope: (projects: number[]) => {
      assertProjectConstraintEvidence({
        resourceLabel: "Saved Explore query",
        scopedProjectSlug,
        hasEvidence:
          projectId !== undefined &&
          projects.length === 1 &&
          projects[0] === projectId,
      });
    },
  };
}
