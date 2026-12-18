import {
  ApiClientError,
  type Project,
  type SentryApiService,
} from "../../../api-client";
import { ConfigurationError } from "../../../errors";
import type { SideQuestDataset } from "../../../internal/search-side-quests";
import { apiServiceFromContext } from "../../../internal/tool-helpers/api";
import { logIssue } from "../../../telem/logging";
import type { ServerContext } from "../../../types";

const PROJECT_LIMIT = 25;
const TIMEOUT_MS = 3000;

const USAGE_CATEGORY = { logs: "log_item", spans: "span" } as const;

interface Target {
  organizationSlug: string;
  regionUrl: string | null;
}

/**
 * Makes a request that only a side quest needs, so this returns undefined when
 * it is slow or fails.
 */
async function tryRequest<T>(
  context: ServerContext,
  { organizationSlug, regionUrl }: Target,
  request: (apiService: SentryApiService) => Promise<T>,
): Promise<T | undefined> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = context.signal
    ? AbortSignal.any([context.signal, timeout])
    : timeout;
  try {
    return await request(
      apiServiceFromContext(
        { ...context, signal },
        { regionUrl: regionUrl ?? undefined },
      ),
    );
  } catch (error) {
    if (
      !signal.aborted &&
      !(error instanceof ApiClientError) &&
      !(error instanceof ConfigurationError)
    ) {
      logIssue(error, {
        loggerScope: ["tools", "search-events", "side-quest-requests"],
        contexts: { request: { organizationSlug } },
      });
    }
    return undefined;
  }
}

/** Lists the organization's projects for an all-projects search. */
export async function tryListProjects(
  context: ServerContext,
  target: Target,
): Promise<{ projects: Project[]; hasMore: boolean } | undefined> {
  return await tryRequest(context, target, async (apiService) => {
    const { projects, nextCursor } = await apiService.listProjects(
      target.organizationSlug,
      { limit: PROJECT_LIMIT },
    );
    return { projects, hasMore: nextCursor !== null };
  });
}

/** Gets a project, for a side quest that needs its flags. */
export async function tryGetProject(
  context: ServerContext,
  target: Target & { projectSlugOrId: string },
): Promise<Project | undefined> {
  return await tryRequest(
    context,
    target,
    async (apiService) =>
      await apiService.getProject({
        organizationSlug: target.organizationSlug,
        projectSlugOrId: target.projectSlugOrId,
      }),
  );
}

/** Gets what happened to the project's data in the last 24 hours. */
export async function tryGetRecentUsage(
  context: ServerContext,
  target: Target & { projectId: string; dataset: SideQuestDataset },
) {
  return await tryRequest(
    context,
    target,
    async (apiService) =>
      await apiService.getUsageByOutcome({
        organizationSlug: target.organizationSlug,
        projectId: target.projectId,
        category: USAGE_CATEGORY[target.dataset],
        statsPeriod: "24h",
        interval: "1h",
      }),
  );
}
