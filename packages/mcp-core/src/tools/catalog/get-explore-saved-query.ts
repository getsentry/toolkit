import { defineTool } from "../../internal/tool-helpers/define";
import {
  resolveSavedQueryTarget,
  savedQueryId,
  savedQueryOutputSchema,
  savedQueryResult,
  savedQueryTarget,
} from "../support/explore-saved-queries";

export default defineTool({
  name: "get_explore_saved_query",
  title: "Get Explore Saved Query",
  description:
    "Retrieve an Explore saved query by ID, including filters, project scope, interval, and each chart's ordered transformations. Returns the saved configuration and a link to open it from Saved Queries.",
  skills: ["inspect"],
  requiredScopes: ["project:read", "saved_query:read"],
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: true,
  },
  inputSchema: { ...savedQueryTarget, savedQueryId },
  outputSchema: savedQueryOutputSchema,
  async handler(params, context) {
    const { api, assertProjectScope, resolveProjectFilter } =
      await resolveSavedQueryTarget(params, context);
    const savedQuery = await api.getExploreSavedQuery(
      params.organizationSlug,
      params.savedQueryId,
    );
    assertProjectScope(savedQuery.projects);
    return savedQueryResult(
      api,
      params.organizationSlug,
      savedQuery,
      await resolveProjectFilter(savedQuery.projects),
    );
  },
});
