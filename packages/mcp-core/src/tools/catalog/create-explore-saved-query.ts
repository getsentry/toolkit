import { exploreSavedQueryDefinition } from "../../api-client/explore-saved-query";
import { defineTool } from "../../internal/tool-helpers/define";
import {
  resolveSavedQueryTarget,
  savedQueryOutputSchema,
  savedQueryResult,
  savedQueryTarget,
} from "../support/explore-saved-queries";

export default defineTool({
  name: "create_explore_saved_query",
  title: "Create Explore Saved Query",
  description:
    "Save an Explore query with its dataset, project filters, time range, interval, and ordered chart transformations. Use get_explore_saved_query to retrieve it by ID.",
  skills: ["project-management"],
  requiredScopes: ["saved_query:write"],
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  inputSchema: { ...savedQueryTarget, definition: exploreSavedQueryDefinition },
  outputSchema: savedQueryOutputSchema,
  async handler(params, context) {
    const { organizationSlug, definition } = params;
    const { api, projectId, assertProjectScope } =
      await resolveSavedQueryTarget(params, context);
    const projects =
      definition.projects ??
      (projectId === undefined ? undefined : [projectId]);
    assertProjectScope(projects);
    const savedQuery = await api.saveExploreQuery(organizationSlug, {
      ...definition,
      projects,
    });
    return savedQueryResult(api, organizationSlug, savedQuery);
  },
});
