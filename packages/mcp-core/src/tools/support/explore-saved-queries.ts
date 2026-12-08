import { z } from "zod";
import type { SentryApiService } from "../../api-client";
import { exploreSavedQueryResponse } from "../../api-client/explore-saved-query";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { structuredResult } from "../../internal/tool-helpers/results";
import { ParamOrganizationSlug, ParamRegionUrl } from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import type { ServerContext } from "../../types";
import { assertProjectConstraintEvidence } from "../catalog/support/project-constraints";

export const savedQueryTarget = {
  organizationSlug: ParamOrganizationSlug,
  regionUrl: ParamRegionUrl.nullable().default(null),
};

export const savedQueryId = z
  .string()
  .regex(/^[1-9]\d*$/)
  .describe("Numeric Explore saved query ID.");

const savedQuerySchema = exploreSavedQueryResponse.extend({
  savedQueriesUrl: z
    .string()
    .describe(
      "Sentry's Saved Queries page filtered by the saved query name. Open the matching query there.",
    ),
});

export const savedQueryOutputSchema = z.object({
  savedQuery: savedQuerySchema,
});

export function savedQueryResult(
  api: SentryApiService,
  organizationSlug: string,
  savedQuery: z.infer<typeof exploreSavedQueryResponse>,
) {
  return structuredResult<z.output<typeof savedQueryOutputSchema>>({
    savedQuery: {
      ...savedQuery,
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
  const project = scopedProjectSlug
    ? await api.getProject({
        organizationSlug,
        projectSlugOrId: scopedProjectSlug,
      })
    : null;

  return {
    api,
    projectId: project ? Number(project.id) : undefined,
    assertProjectScope: (projects: number[] | undefined) => {
      assertProjectConstraintEvidence({
        resourceLabel: "Saved Explore query",
        scopedProjectSlug,
        hasEvidence:
          project !== null &&
          projects?.length === 1 &&
          String(projects[0]) === project.id,
      });
    },
  };
}
