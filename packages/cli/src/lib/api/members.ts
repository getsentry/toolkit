/**
 * Organization member API functions
 *
 * List the members of an organization, or of the teams with access to a
 * project.
 */

import {
  type ListOrganizationMembersData,
  type ListOrganizationMembersResponse,
  listOrganizationMembers,
  listProjectMembers as sdkListProjectMembers,
} from "@sentry/api";

import { omitUndefined } from "../omit-undefined.js";
import {
  getOrgSdkConfig,
  type PaginatedResponse,
  unwrapPaginatedResult,
  unwrapResult,
} from "./infrastructure.js";

/** A member of an organization, or an invite to it. */
export type SentryMember = ListOrganizationMembersResponse[number];

/**
 * List one page of an organization's members and pending invites.
 *
 * @param options - Pagination options; `query` keeps only members whose
 *   name, username, or email contains it (matched by the server)
 */
export async function listMembersPaginated(
  orgSlug: string,
  options: {
    cursor?: string | undefined;
    perPage?: number | undefined;
    query?: string | undefined;
  } = {},
): Promise<PaginatedResponse<SentryMember[]>> {
  const config = getOrgSdkConfig();
  const result = await listOrganizationMembers({
    ...config,
    path: { organization_id_or_slug: orgSlug },
    // The endpoint takes `per_page` like every paginated one; the spec
    // leaves it out.
    query: omitUndefined({
      cursor: options.cursor,
      per_page: options.perPage ?? 100,
      query: options.query,
    }) as NonNullable<ListOrganizationMembersData["query"]>,
  });
  return unwrapPaginatedResult<SentryMember[]>(
    result,
    "Failed to list members",
  );
}

/** List the first page of an organization's members and pending invites. */
export async function listMembers(orgSlug: string): Promise<SentryMember[]> {
  return (await listMembersPaginated(orgSlug)).data;
}

/**
 * List the org members on the teams with access to a project. Sentry
 * returns them all in one response.
 */
export async function listProjectMembers(
  orgSlug: string,
  projectSlug: string,
): Promise<SentryMember[]> {
  const config = getOrgSdkConfig();
  const result = await sdkListProjectMembers({
    ...config,
    path: {
      organization_id_or_slug: orgSlug,
      project_id_or_slug: projectSlug,
    },
  });
  return unwrapResult<SentryMember[]>(result, "Failed to list project members");
}
