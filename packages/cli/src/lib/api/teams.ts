/**
 * Team API functions
 *
 * CRUD operations for Sentry teams, including project-scoped team listing.
 */

import {
  addOrganizationMemberTeam,
  addProjectTeam,
  createOrganizationTeam,
  deleteProjectTeam,
  listOrganizationTeams,
  listProjectTeams as sdkListProjectTeams,
} from "@sentry/api";

import type { SentryTeam } from "../../types/index.js";

import { logger } from "../logger.js";

import {
  getOrgSdkConfig,
  type PaginatedResponse,
  unwrapPaginatedResult,
  unwrapResult,
} from "./infrastructure.js";
import { reportCliError } from "../error-reporting.js";
import { omitUndefined } from "../omit-undefined.js";

/**
 * List teams in an organization.
 * Uses region-aware routing for multi-region support.
 */
export async function listTeams(orgSlug: string): Promise<SentryTeam[]> {
  const config = getOrgSdkConfig();

  const result = await listOrganizationTeams({
    ...config,
    path: { organization_id_or_slug: orgSlug },
  });

  return unwrapResult<SentryTeam[]>(result, "Failed to list teams");
}

/**
 * List teams in an organization with pagination control.
 * Returns a single page of results with cursor metadata.
 *
 * @param orgSlug - Organization slug
 * @param options - Pagination options; `query` keeps only teams whose slug
 *   or name contains it (case-insensitive, matched by the server)
 * @returns Single page of teams with cursor metadata
 */
export async function listTeamsPaginated(
  orgSlug: string,
  options: {
    cursor?: string | undefined;
    perPage?: number | undefined;
    query?: string | undefined;
  } = {},
): Promise<PaginatedResponse<SentryTeam[]>> {
  const config = getOrgSdkConfig();

  const result = await listOrganizationTeams({
    ...config,
    path: { organization_id_or_slug: orgSlug },
    query: omitUndefined({
      cursor: options.cursor,
      per_page: options.perPage ?? 25,
      query: options.query,
    }),
  });

  return unwrapPaginatedResult<SentryTeam[]>(result, "Failed to list teams");
}

/**
 * List teams that have access to a specific project.
 *
 * Uses the project-scoped endpoint (`/projects/{org}/{project}/teams/`) which
 * returns only the teams with access to that project, not all teams in the org.
 *
 * @param orgSlug - Organization slug
 * @param projectSlug - Project slug
 * @returns Teams with access to the project
 */
export async function listProjectTeams(
  orgSlug: string,
  projectSlug: string,
): Promise<SentryTeam[]> {
  const config = getOrgSdkConfig();
  const result = await sdkListProjectTeams({
    ...config,
    path: {
      organization_id_or_slug: orgSlug,
      project_id_or_slug: projectSlug,
    },
  });
  return unwrapResult<SentryTeam[]>(result, "Failed to list project teams");
}

/**
 * Create a new team in an organization and add the current user as a member.
 *
 * The Sentry API does not automatically add the creator to a new team,
 * so we follow up with an `addMemberToTeam("me")` call. The member-add
 * is best-effort — if it fails (e.g., permissions), the team is still
 * returned successfully.
 *
 * @param orgSlug - The organization slug
 * @param slug - Team slug
 * @param name - Display name; Sentry uses the slug when omitted
 * @returns The created team
 * @throws {ApiError} 409 if a team with the slug already exists
 */
export async function createTeam(
  orgSlug: string,
  slug: string,
  name?: string,
): Promise<SentryTeam> {
  const config = getOrgSdkConfig();
  const result = await createOrganizationTeam({
    ...config,
    path: { organization_id_or_slug: orgSlug },
    body: name === undefined ? { slug } : { slug, name },
  });
  const team = unwrapResult<SentryTeam>(result, "Failed to create team");

  // Best-effort: add the current user to the team
  try {
    await addMemberToTeam(orgSlug, team.slug, "me");
  } catch (error) {
    reportCliError(error, {
      extra: { orgSlug, teamSlug: team.slug, context: "auto-add member" },
    });
    logger.warn(
      `Team '${team.slug}' was created but you could not be added as a member.`,
    );
  }

  return team;
}

/**
 * Add an organization member to a team.
 *
 * @param orgSlug - The organization slug
 * @param teamSlug - The team slug
 * @param memberId - The member ID (use "me" for the current user)
 */
export async function addMemberToTeam(
  orgSlug: string,
  teamSlug: string,
  memberId: string,
): Promise<void> {
  const config = getOrgSdkConfig();
  const result = await addOrganizationMemberTeam({
    ...config,
    path: {
      organization_id_or_slug: orgSlug,
      member_id: memberId,
      team_id_or_slug: teamSlug,
    },
  });
  unwrapResult(result, "Failed to add member to team");
}

/**
 * Give a team access to a project.
 *
 * @returns The teams with access to the project afterwards
 * @throws {ApiError} 404 if the project or team doesn't exist
 */
export async function addTeamToProject(
  orgSlug: string,
  projectSlug: string,
  teamSlug: string,
): Promise<SentryTeam[]> {
  const config = getOrgSdkConfig();
  const result = await addProjectTeam({
    ...config,
    path: {
      organization_id_or_slug: orgSlug,
      project_id_or_slug: projectSlug,
      team_id_or_slug: teamSlug,
    },
  });
  return unwrapResult<{ teams: SentryTeam[] }>(
    result,
    "Failed to add team to project",
  ).teams;
}

/**
 * Revoke a team's access to a project. Sentry allows removing a project's
 * last team; callers that must keep one check first.
 *
 * @returns The teams with access to the project afterwards
 * @throws {ApiError} 403 if a Team Admin removes a team they don't administer
 */
export async function removeTeamFromProject(
  orgSlug: string,
  projectSlug: string,
  teamSlug: string,
): Promise<SentryTeam[]> {
  const config = getOrgSdkConfig();
  const result = await deleteProjectTeam({
    ...config,
    path: {
      organization_id_or_slug: orgSlug,
      project_id_or_slug: projectSlug,
      team_id_or_slug: teamSlug,
    },
  });
  return unwrapResult<{ teams: SentryTeam[] }>(
    result,
    "Failed to remove team from project",
  ).teams;
}
