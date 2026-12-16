import { ApiClientError, type Project } from "../../../api-client";
import { ConfigurationError } from "../../../errors";
import { apiServiceFromContext } from "../../../internal/tool-helpers/api";
import { logIssue } from "../../../telem/logging";
import type { ServerContext } from "../../../types";

const PROJECT_LIMIT = 25;
const TIMEOUT_MS = 3000;

/**
 * Lists the organization's projects for an all-projects search's side quests.
 * The search doesn't need them, so this returns undefined when the request is
 * slow or fails.
 */
export async function tryListProjects(
  context: ServerContext,
  organizationSlug: string,
  regionUrl: string | null,
): Promise<{ projects: Project[]; hasMore: boolean } | undefined> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = context.signal
    ? AbortSignal.any([context.signal, timeout])
    : timeout;
  try {
    const { projects, nextCursor } = await apiServiceFromContext(
      { ...context, signal },
      { regionUrl: regionUrl ?? undefined },
    ).listProjects(organizationSlug, { limit: PROJECT_LIMIT });
    return { projects, hasMore: nextCursor !== null };
  } catch (error) {
    if (
      !signal.aborted &&
      !(error instanceof ApiClientError) &&
      !(error instanceof ConfigurationError)
    ) {
      logIssue(error, {
        loggerScope: ["tools", "search-events", "project-list"],
        contexts: { request: { organizationSlug } },
      });
    }
    return undefined;
  }
}
