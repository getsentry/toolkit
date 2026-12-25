/**
 * Issues related to an issue.
 */

import {
  listOrganizationIssueRelatedIssues,
  type ListOrganizationIssueRelatedIssuesQueryType,
} from "@sentry/api";
import {
  array,
  custom,
  type InferOutput,
  looseObject,
  number,
  optional,
  string,
} from "valibot";
import type { SentryIssue } from "../../types/index.js";
import { ValidationError } from "../errors.js";
import { parseFieldsList } from "../formatters/json.js";
import { getOrgSdkConfig, unwrapValidatedResult } from "./infrastructure.js";

/**
 * The ways Sentry relates issues. Its `investigations` type is left out: it
 * returns Seer investigations, not issues.
 */
export const ISSUE_RELATION_TYPES = [
  "similar_stacktrace",
  "same_trace",
  "contributing",
  "same_title",
  "same_supergroup",
] as const satisfies readonly ListOrganizationIssueRelatedIssuesQueryType[];

/** A way Sentry relates issues. */
export type IssueRelationType = (typeof ISSUE_RELATION_TYPES)[number];

/**
 * Parse comma-separated relation types. An empty list means every type.
 *
 * @throws {ValidationError} When a type is unknown
 */
export function parseIssueRelationTypes(
  input: string,
): readonly IssueRelationType[] {
  const types = parseFieldsList(input.toLowerCase()).map((value) => {
    const type = ISSUE_RELATION_TYPES.find((known) => known === value);
    if (!type) {
      throw new ValidationError(
        `Invalid relation type "${value}". Must be one of: ${ISSUE_RELATION_TYPES.join(", ")}`,
        "related",
      );
    }
    return type;
  });
  return types.length > 0 ? types : ISSUE_RELATION_TYPES;
}

const RelatedIssuesSchema = looseObject({
  data: array(
    looseObject({
      issue: custom<SentryIssue>(
        (issue) => typeof issue === "object" && issue !== null,
      ),
      relations: array(
        looseObject({ type: string(), score: optional(number()) }),
      ),
    }),
  ),
  meta: looseObject({
    types: array(
      looseObject({
        type: string(),
        status: string(),
        detail: optional(string()),
      }),
    ),
  }),
});

/** The related issues, and whether each requested type ran. */
type RelatedIssues = InferOutput<typeof RelatedIssuesSchema>;

/**
 * Find the issues related to an issue, from its latest event.
 *
 * @param orgSlug - Organization slug
 * @param issueId - Numeric issue ID
 * @param options.types - Relation types to look for
 * @param options.limit - Most issues to return for each type (at most 100)
 */
export async function getRelatedIssues(
  orgSlug: string,
  issueId: string,
  options: { types: readonly IssueRelationType[]; limit: number },
): Promise<RelatedIssues> {
  const result = await listOrganizationIssueRelatedIssues({
    ...getOrgSdkConfig(),
    path: { organization_id_or_slug: orgSlug, issue_id: issueId },
    query: { type: [...options.types], limit: options.limit },
  });
  return unwrapValidatedResult(
    result,
    "Failed to find related issues",
    RelatedIssuesSchema,
    `/organizations/${orgSlug}/issues/${issueId}/related/`,
  );
}
