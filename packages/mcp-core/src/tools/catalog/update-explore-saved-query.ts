import { UserInputError } from "../../errors";
import { defineTool } from "../../internal/tool-helpers/define";
import { withFreshRead } from "../../internal/fresh-reads";
import { omitUndefined } from "../../internal/type-guards";
import {
  assertTimeRange,
  resolveSavedQueryTarget,
  savedQueryDefinition,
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
  access: ["project-management"],
  requiredScopes: ["project:read", "saved_query:read", "saved_query:write"],
  undo: "self",
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  inputSchema: {
    ...savedQueryTarget,
    savedQueryId,
    changes: savedQueryDefinition.partial(),
  },
  outputSchema: savedQueryOutputSchema,
  async handler(params, context) {
    const { organizationSlug, savedQueryId: id } = params;
    const { projectFilter, ...changes } = omitUndefined(params.changes);
    if (!projectFilter && Object.keys(changes).length === 0) {
      // oxlint-disable-next-line toolkit/no-handler-input-checks -- the tool resends the full query, so an empty edit silently rewrites it
      throw new UserInputError(
        "Provide at least one field to update on the saved query.",
      );
    }

    const { api, assertProjectScope, resolveProjectIds, resolveProjectFilter } =
      await resolveSavedQueryTarget(params, context);
    const {
      id: _,
      expired,
      // Sentry preserves the stored priority when PUT omits it.
      queryPriority: _queryPriority,
      ...definition
    } = await withFreshRead(() =>
      api.getExploreSavedQuery(organizationSlug, id),
    );
    assertProjectScope(definition.projects);
    if (
      expired &&
      changes.statsPeriod == null &&
      (changes.start == null || changes.end == null)
    ) {
      throw new UserInputError(
        "The saved time range has expired. Set statsPeriod, or both start and end, to replace it.",
      );
    }

    // A new range of one kind replaces the saved range of the other kind.
    const replacedRange =
      changes.statsPeriod != null
        ? { start: null, end: null }
        : changes.start != null || changes.end != null
          ? { statsPeriod: null }
          : {};
    const updated = {
      ...definition,
      // Sentry's UI moves segment_spans queries to spans when it saves them.
      dataset:
        definition.dataset === "segment_spans" ? "spans" : definition.dataset,
      ...replacedRange,
      ...changes,
    };
    assertTimeRange(updated);
    const projects = projectFilter
      ? await resolveProjectIds(projectFilter)
      : definition.projects;
    assertProjectScope(projects);
    await resolveProjectFilter(projects);
    const savedQuery = await api.saveExploreQuery(
      organizationSlug,
      { ...updated, projects },
      id,
    );
    return savedQueryResult(
      api,
      organizationSlug,
      savedQuery,
      await resolveProjectFilter(savedQuery.projects),
    );
  },
});
