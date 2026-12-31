/**
 * Integration API functions
 *
 * List, fetch, and uninstall integrations installed on a Sentry organization
 * (GitHub, GitLab, Slack, Jira, ...), and start a GitHub install that a person
 * approves in the browser. Other providers can't be installed from here:
 * Sentry's install pipeline is browser-session bound.
 */

import {
  deleteOrganizationIntegration,
  getOrganizationIntegration,
  type ListOrganizationIntegrationsData,
  listOrganizationIntegrations,
} from "@sentry/api";
import {
  type InferOutput,
  nullish,
  object,
  picklist,
  pipe,
  regex,
  string,
} from "valibot";

import type { SentryIntegration } from "../../types/index.js";
import { ApiError } from "../errors.js";
import { useAccountForOrg } from "../region.js";
import { getControlSiloUrl } from "../sentry-client.js";
import {
  apiRequestToRegion,
  getOrgSdkConfig,
  type PaginatedResponse,
  unwrapPaginatedResult,
  unwrapResult,
} from "./infrastructure.js";

/**
 * Query shared by every integration list request.
 *
 * Sentry includes third-party configuration unless `includeConfig` is the
 * literal string `"0"` (any other value, including `false`, enables it),
 * and fetching that config can add several seconds per request. The
 * generated client types the param as boolean, hence the cast.
 */
const LIST_QUERY = {
  includeConfig: "0" as unknown as boolean,
} satisfies ListOrganizationIntegrationsData["query"];

/**
 * SDK config for the integration endpoints. Sentry serves them from the
 * control silo, so they go to the configured base URL rather than the org's
 * region, and nothing looks the org up on the way. Switch to the account
 * that knows the org first, so that base URL is its server.
 */
function getIntegrationSdkConfig(orgSlug: string) {
  useAccountForOrg(orgSlug);
  return getOrgSdkConfig();
}

/**
 * List one page of integrations installed on an organization.
 *
 * Includes integrations that are disabled or pending deletion.
 *
 * @param orgSlug - Organization slug
 * @param options - Pagination options
 * @returns Single page of integrations with cursor metadata
 * @throws {ApiError} When the response is not an array
 */
export async function listIntegrationsPaginated(
  orgSlug: string,
  options: { cursor?: string | undefined; perPage?: number | undefined } = {},
): Promise<PaginatedResponse<SentryIntegration[]>> {
  const config = getIntegrationSdkConfig(orgSlug);

  const result = await listOrganizationIntegrations({
    ...config,
    path: { organization_id_or_slug: orgSlug },
    query: {
      ...LIST_QUERY,
      cursor: options.cursor,
      per_page: options.perPage ?? 25,
    } as NonNullable<ListOrganizationIntegrationsData["query"]>,
  });

  const paginated = unwrapPaginatedResult<SentryIntegration[]>(
    result,
    "Failed to list integrations",
  );

  if (!Array.isArray(paginated.data)) {
    throw new ApiError(
      "Failed to list integrations: unexpected response format",
      result.response?.status ?? 0,
      "Expected the integrations endpoint to return an array. Check the configured Sentry URL and the endpoint response.",
    );
  }
  return paginated;
}

/**
 * List the first page of integrations installed on an organization.
 *
 * @param orgSlug - Organization slug
 * @returns Integrations on the first page
 */
export async function listIntegrations(
  orgSlug: string,
): Promise<SentryIntegration[]> {
  const { data } = await listIntegrationsPaginated(orgSlug);
  return data;
}

/**
 * Fetch one installed integration.
 *
 * @param orgSlug - Organization slug
 * @param integrationId - Numeric integration ID
 * @returns The integration
 * @throws {ApiError} 404 when the integration is not installed on the org
 */
export async function getIntegration(
  orgSlug: string,
  integrationId: string,
): Promise<SentryIntegration> {
  const config = getIntegrationSdkConfig(orgSlug);

  const result = await getOrganizationIntegration({
    ...config,
    path: { organization_id_or_slug: orgSlug, integration_id: integrationId },
  });

  return unwrapResult<SentryIntegration>(
    result,
    `Failed to get integration '${integrationId}'`,
  );
}

/**
 * Uninstall an integration from an organization.
 *
 * Sentry marks the install as pending deletion and removes it, along with
 * its linked issues, asynchronously. Requires the `org:integrations` or
 * `org:admin` scope.
 *
 * @param orgSlug - Organization slug
 * @param integrationId - Numeric integration ID
 */
export async function deleteIntegration(
  orgSlug: string,
  integrationId: string,
): Promise<void> {
  const config = getIntegrationSdkConfig(orgSlug);

  const result = await deleteOrganizationIntegration({
    ...config,
    path: { organization_id_or_slug: orgSlug, integration_id: integrationId },
  });

  unwrapResult(result, `Failed to delete integration '${integrationId}'`);
}

const GithubInstallSessionSchema = object({
  /** Session ID, for {@link getGithubInstallSession} */
  id: string(),
  /** Sentry page where a person approves the install. Not checked here */
  installUrl: string(),
  /** Code the page shows too */
  userCode: pipe(string(), regex(/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/)),
});

/** A GitHub install waiting for a person to approve it in the browser. */
export type GithubInstallSession = InferOutput<
  typeof GithubInstallSessionSchema
>;

const GithubInstallSessionStateSchema = object({
  /**
   * `pending` until the install ends. An `expired` install that Sentry was
   * still linking can change once more; the other values are final
   */
  status: picklist([
    "pending",
    "completed",
    "denied",
    "needs_owner_approval",
    "failed",
    "expired",
  ]),
  /** ID of the installed integration, once completed */
  integrationId: nullish(pipe(string(), regex(/^\d+$/)), null),
  /** GitHub account the integration is installed on, once completed */
  githubAccount: nullish(string(), null),
  /** Why the install ended, for people */
  detail: nullish(string(), null),
});

/** Progress of a {@link GithubInstallSession}. */
export type GithubInstallSessionState = InferOutput<
  typeof GithubInstallSessionStateSchema
>;

/**
 * Ask Sentry to connect a GitHub account to an organization. Nothing is
 * installed until a person approves it at the returned URL, and Sentry links
 * no other account.
 *
 * @param orgSlug - Organization slug
 * @param githubOrg - Login of the GitHub organization or personal account
 * @throws {ApiError} 400 when Sentry rejects `githubOrg`, 404 when the server doesn't support install sessions or
 *   they aren't enabled for the org
 */
export async function createGithubInstallSession(
  orgSlug: string,
  githubOrg: string,
): Promise<GithubInstallSession> {
  useAccountForOrg(orgSlug);
  const { data } = await apiRequestToRegion(
    getControlSiloUrl(),
    `/organizations/${encodeURIComponent(orgSlug)}/integrations/github/install-sessions/`,
    {
      method: "POST",
      body: { githubOrg },
      schema: GithubInstallSessionSchema,
    },
  );
  return data;
}

/**
 * Read how far a GitHub install got. Only the user who created the session
 * can read it. Poll with `disableResponseCache()`, or a cached `pending`
 * hides the result.
 *
 * @param orgSlug - Organization slug the session was created for
 * @param sessionId - ID from {@link createGithubInstallSession}
 */
export async function getGithubInstallSession(
  orgSlug: string,
  sessionId: string,
): Promise<GithubInstallSessionState> {
  useAccountForOrg(orgSlug);
  const { data } = await apiRequestToRegion(
    getControlSiloUrl(),
    `/organizations/${encodeURIComponent(orgSlug)}/integrations/github/install-sessions/${encodeURIComponent(sessionId)}/`,
    { schema: GithubInstallSessionStateSchema },
  );
  return data;
}
