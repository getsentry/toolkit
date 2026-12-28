import { defineTool } from "../../internal/tool-helpers/define";
import {
  assertTimeRange,
  resolveSavedQueryTarget,
  savedQueryDefinition,
  savedQueryOutputSchema,
  savedQueryResult,
  savedQueryTarget,
} from "../support/explore-saved-queries";

export default defineTool({
  name: "create_explore_saved_query",
  title: "Create Explore Saved Query",
  description:
    "Save an Explore query with its dataset, project filters, time range, interval, and ordered chart transformations. Use get_explore_saved_query to retrieve it by ID.",
  access: ["project-management"],
  requiredScopes: ["project:read", "saved_query:write"],
  undo: { irreversible: "No tool deletes a saved query." },
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  inputSchema: { ...savedQueryTarget, definition: savedQueryDefinition },
  outputSchema: savedQueryOutputSchema,
  async handler(params, context) {
    const {
      organizationSlug,
      definition: { projectFilter, ...definition },
    } = params;
    assertTimeRange(definition);
    const {
      api,
      projectId,
      assertProjectScope,
      resolveProjectIds,
      resolveProjectFilter,
    } = await resolveSavedQueryTarget(params, context);
    const projects = projectFilter
      ? await resolveProjectIds(projectFilter)
      : projectId === undefined
        ? []
        : [projectId];
    assertProjectScope(projects);
    const savedQuery = await api.saveExploreQuery(organizationSlug, {
      ...definition,
      projects,
    });
    return savedQueryResult(
      api,
      organizationSlug,
      savedQuery,
      await resolveProjectFilter(savedQuery.projects),
    );
  },
});
