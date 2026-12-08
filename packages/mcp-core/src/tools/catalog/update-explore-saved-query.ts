import { exploreSavedQueryDefinition } from "../../api-client/explore-saved-query";
import { UserInputError } from "../../errors";
import { defineTool } from "../../internal/tool-helpers/define";
import { withFreshRead } from "../../internal/fresh-reads";
import { omitUndefined } from "../../internal/type-guards";
import {
  resolveSavedQueryTarget,
  savedQueryId,
  savedQueryOutputSchema,
  savedQueryResult,
  savedQueryTarget,
} from "../support/explore-saved-queries";

export default defineTool({
  name: "update_explore_saved_query",
  title: "Update Explore Saved Query",
  description:
    "Update an Explore saved query by ID. Omitted top-level fields keep their saved values. Supplying query replaces the entire query list. Copy the saved list before editing a chart and use transformations: [] to clear its pipeline.",
  skills: ["project-management"],
  requiredScopes: ["saved_query:read", "saved_query:write"],
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  inputSchema: {
    ...savedQueryTarget,
    savedQueryId,
    changes: exploreSavedQueryDefinition.partial(),
  },
  outputSchema: savedQueryOutputSchema,
  async handler(params, context) {
    const { organizationSlug, savedQueryId: id } = params;
    const changes = omitUndefined(params.changes);
    if (Object.keys(changes).length === 0) {
      throw new UserInputError(
        "Provide at least one field to update on the saved query.",
      );
    }

    const { api, assertProjectScope } = await resolveSavedQueryTarget(
      params,
      context,
    );
    const {
      id: _,
      expired,
      queryPriority: _queryPriority,
      ...definition
    } = await withFreshRead(() =>
      api.getExploreSavedQuery(organizationSlug, id),
    );
    assertProjectScope(definition.projects);
    if (expired && (changes.start === undefined || changes.end === undefined)) {
      throw new UserInputError(
        "The saved time range has expired. Set both start and end to replace it, or clear both with null and set statsPeriod.",
      );
    }

    const updated = { ...definition, ...changes };
    assertProjectScope(updated.projects);
    const savedQuery = await api.saveExploreQuery(
      organizationSlug,
      updated,
      id,
    );
    return savedQueryResult(api, organizationSlug, savedQuery);
  },
});
