/**
 * Repository API functions
 *
 * Functions for listing and finding Sentry repositories in an organization.
 */

import {
  type ListProjectRepositoriesResponse,
  linkProjectRepository,
  listOrganizationRepos,
  listProjectRepositories,
  unlinkProjectRepository,
} from "@sentry/api";
import {
  array,
  type InferOutput,
  looseObject,
  optional,
  safeParse,
  string,
} from "valibot";

import type { SentryRepository } from "../../types/index.js";
import { getCachedRepos, setCachedRepos } from "../db/repo-cache.js";
import { ApiError } from "../errors.js";
import { isSameRepository } from "../git.js";
import { logger } from "../logger.js";

import {
  API_MAX_PER_PAGE,
  autoPaginate,
  getOrgSdkConfig,
  MAX_PAGINATION_PAGES,
  type PaginatedResponse,
  unwrapPaginatedResult,
  unwrapResult,
} from "./infrastructure.js";
import { omitUndefined } from "../omit-undefined.js";

const log = logger.withTag("api.repositories");

/**
 * List repositories in an organization.
 * Uses region-aware routing for multi-region support.
 *
 * Returns a single unpaginated page (typically 25 items). For the full
 * list, use {@link listAllRepositories} — it walks every page.
 */
export async function listRepositories(
  orgSlug: string,
): Promise<SentryRepository[]> {
  const config = getOrgSdkConfig();

  const result = await listOrganizationRepos({
    ...config,
    path: { organization_id_or_slug: orgSlug },
  });

  return unwrapResult<SentryRepository[]>(
    result,
    "Failed to list repositories",
  );
}

/**
 * List repositories in an organization with pagination control.
 * Returns a single page of results with cursor metadata.
 *
 * @param orgSlug - Organization slug
 * @param options - Pagination options, plus `query` to keep only repositories
 *   whose name contains it (case-insensitive, matched by the server) and
 *   `expand` for optional fields, such as `projects`
 * @returns Single page of repositories with cursor metadata
 * @throws {ApiError} When the response is not an array of repositories
 */
export async function listRepositoriesPaginated(
  orgSlug: string,
  options: {
    cursor?: string | undefined;
    perPage?: number | undefined;
    query?: string | undefined;
    expand?: string[] | undefined;
    signal?: AbortSignal | undefined;
  } = {},
): Promise<PaginatedResponse<SentryRepository[]>> {
  const config = getOrgSdkConfig();

  const result = await listOrganizationRepos({
    ...config,
    path: { organization_id_or_slug: orgSlug },
    query: omitUndefined({
      cursor: options.cursor,
      per_page: options.perPage ?? 25,
      query: options.query,
      expand: options.expand,
    }),
    ...(options.signal && { signal: options.signal }),
  });

  const paginated = unwrapPaginatedResult<SentryRepository[]>(
    result,
    "Failed to list repositories",
  );

  if (!result.response) {
    throw new ApiError("Repository list returned no HTTP response", 0);
  }

  if (!Array.isArray(paginated.data)) {
    throw new ApiError(
      "Failed to list repositories: unexpected response format",
      result.response.status,
      "Expected the repositories endpoint to return an array. Check the configured Sentry URL and the endpoint response.",
      new URL(result.request.url).pathname,
    );
  }
  return paginated;
}

/**
 * List **all** repositories in an organization by walking every page.
 *
 * Used by the offline repo cache and anywhere else we need the complete
 * set (not just the first page). Bounded by `autoPaginate`'s
 * {@link MAX_PAGINATION_PAGES} safety limit.
 *
 * @param orgSlug - Organization slug
 * @returns All Sentry-registered repositories across all pages
 */
export async function listAllRepositories(
  orgSlug: string,
): Promise<SentryRepository[]> {
  const { data } = await autoPaginate(
    (cursor) =>
      listRepositoriesPaginated(orgSlug, {
        cursor,
        perPage: API_MAX_PER_PAGE,
      }),
    MAX_PAGINATION_PAGES * API_MAX_PER_PAGE,
  );
  return data;
}

/**
 * List repositories in an organization, preferring the offline cache.
 *
 * On cache hit: returns the stored list immediately (no network).
 * On cache miss (or stale): refetches the **complete** list via
 * {@link listAllRepositories} (walks all pages) and refreshes the cache.
 * Network/API failures bubble up — callers should decide how to handle
 * them (typically a hard error, since repo resolution has no other
 * source of truth).
 *
 * The cache write is wrapped in try/catch so a read-only or corrupted
 * SQLite database doesn't crash a command whose primary API fetch
 * already succeeded — following the project's established cache-write
 * resilience pattern.
 *
 * @param orgSlug - Organization slug
 * @returns All Sentry-registered repositories for the org
 */
export async function listRepositoriesCached(
  orgSlug: string,
): Promise<SentryRepository[]> {
  const cached = getCachedRepos(orgSlug);
  if (cached) {
    return cached;
  }
  const fresh = await listAllRepositories(orgSlug);
  try {
    setCachedRepos(orgSlug, fresh);
  } catch (error) {
    // Non-essential: the primary API fetch already succeeded. A read-only
    // DB or transient write failure shouldn't fail the whole command.
    log.debug(
      `Could not persist repo cache for '${orgSlug}': ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return fresh;
}

/** Characters that GitLab slugs use where the display name has spaces. */
const SLUG_SEPARATOR_RE = /[-_.]+/g;

/**
 * Search the org's repositories for one named `owner/repo`, as a git remote
 * or `--repo` gives it.
 *
 * Asks the server to filter by name (orgs can have tens of thousands of
 * repositories). The full path is tried first; GitLab names do not contain
 * it (`Group / Project`), so the last path segment is tried next, then that
 * segment with `-`, `_`, and `.` read as spaces, since GitLab derives the
 * slug `my-project` from the display name `My Project`. Hits must match the
 * exact name or the URL path, so a loose query cannot pick the wrong
 * repository.
 *
 * @param expand - Optional repository fields to expand, such as `projects`
 * @param signal - Aborts the search
 * @returns The match, whether any search returned repositories, and the
 *   repositories that were returned (for "did you mean" hints)
 */
export async function findSentryRepository(
  orgSlug: string,
  localRepo: string,
  expand?: string[],
  signal?: AbortSignal,
): Promise<{
  match?: SentryRepository;
  foundAnyRepos: boolean;
  candidates: SentryRepository[];
}> {
  const lastSegment = localRepo.split("/").at(-1) ?? localRepo;
  const spacedSegment = lastSegment.replace(SLUG_SEPARATOR_RE, " ");
  const queries = [...new Set([localRepo, lastSegment, spacedSegment])];
  const candidates: SentryRepository[] = [];
  let foundAnyRepos = false;

  for (const query of queries) {
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGINATION_PAGES; page++) {
      // oxlint-disable-next-line no-await-in-loop -- each page needs the cursor from the page before
      const result = await listRepositoriesPaginated(orgSlug, {
        cursor,
        perPage: API_MAX_PER_PAGE,
        query,
        expand,
        signal,
      });
      if (result.data.length > 0) {
        foundAnyRepos = true;
      }
      const match = result.data.find((r) => isSameRepository(r, localRepo));
      if (match) {
        return { match, foundAnyRepos, candidates };
      }
      candidates.push(...result.data);
      if (!result.nextCursor) {
        break;
      }
      cursor = result.nextCursor;
    }
  }

  return { foundAnyRepos, candidates };
}

/** A project linked to a repository, as `expand=projects` returns it. */
const LinkedProjectSchema = looseObject({
  id: string(),
  slug: string(),
  source: string(),
  /** Source roots of the project's code mappings, such as `packages/web/` */
  sourceRoots: optional(array(string())),
});

/** A project linked to a repository, strongest link first. */
export type LinkedProject = InferOutput<typeof LinkedProjectSchema>;

/**
 * Find the projects that an organization links to the local repository.
 *
 * Sentry links projects to repositories during SCM-first project creation,
 * when it derives code mappings, and in project settings. The server lists
 * them strongest link first. A server too old to expand `projects` returns
 * none, so callers fall back to their next detection step.
 *
 * @param orgSlug - Organization to search
 * @param localRepo - Repository path from the git remote (`owner/repo`)
 * @returns The linked projects, or an empty list when the repository is
 *   not in Sentry or has no linked project
 */
export async function findRepositoryProjects(
  orgSlug: string,
  localRepo: string,
): Promise<LinkedProject[]> {
  const { match } = await findSentryRepository(orgSlug, localRepo, [
    "projects",
  ]);
  const parsed = safeParse(array(LinkedProjectSchema), match?.["projects"]);
  return parsed.success ? parsed.output : [];
}

/**
 * Link a project to a repository as one the Sentry CLI found. An existing
 * link keeps its source when that source is stronger than `cli`.
 *
 * @param orgSlug - Organization slug or ID
 * @param project - Project slug or ID
 * @param repositoryId - Sentry repository ID
 * @param signal - Aborts the request
 * @throws {ApiError} When the request fails, such as without `project:write`
 */
export async function linkProjectToRepository(
  orgSlug: string,
  project: string,
  repositoryId: string,
  signal?: AbortSignal,
): Promise<void> {
  const result = await linkProjectRepository({
    ...getOrgSdkConfig(),
    path: { organization_id_or_slug: orgSlug, project_id_or_slug: project },
    body: { repositoryId: Number(repositoryId), source: "cli" },
    ...(signal && { signal }),
  });
  unwrapResult(result, "Failed to link the repository to the project");
}

/**
 * Remove the link between a project and a repository. The repository stays
 * in the organization.
 *
 * @param orgSlug - Organization slug or ID
 * @param project - Project slug or ID
 * @param repositoryId - Sentry repository ID
 * @throws {ApiError} When the request fails, such as with a 409 while the
 *   link has code mappings or Seer settings
 */
export async function unlinkProjectFromRepository(
  orgSlug: string,
  project: string,
  repositoryId: string,
): Promise<void> {
  const result = await unlinkProjectRepository({
    ...getOrgSdkConfig(),
    path: {
      organization_id_or_slug: orgSlug,
      project_id_or_slug: project,
      repo_id: Number(repositoryId),
    },
  });
  unwrapResult(result, "Failed to unlink the repository from the project");
}

/**
 * List the repositories linked to a project.
 *
 * Reads one page of links, which is enough: a project has few of them.
 *
 * @param orgSlug - Organization slug or ID
 * @param project - Project slug or ID
 * @param signal - Aborts the request
 */
export async function listRepositoryLinks(
  orgSlug: string,
  project: string,
  signal?: AbortSignal,
): Promise<ListProjectRepositoriesResponse> {
  const result = await listProjectRepositories({
    ...getOrgSdkConfig(),
    path: { organization_id_or_slug: orgSlug, project_id_or_slug: project },
    ...(signal && { signal }),
  });
  return unwrapResult<ListProjectRepositoriesResponse>(
    result,
    "Failed to list the repositories of the project",
  );
}

/** How strong a link that the CLI made is. */
const CLI_LINK_PRIORITY = 300;

/**
 * How strong each kind of link is, from Sentry's `SOURCE_PRIORITY`. The
 * server sorts the projects of one organization by it; this sorts the
 * projects of several organizations together.
 */
const LINK_PRIORITY: Record<string, number> = {
  manual: 500,
  scm_onboarding: 500,
  seer_preference: 500,
  cli: CLI_LINK_PRIORITY,
  auto_event: 200,
  auto_name_match: 100,
};

/**
 * Whether a project is linked to a repository by a person or by the CLI,
 * rather than by one of Sentry's guesses.
 *
 * @param orgSlug - Organization slug or ID
 * @param project - Project slug or ID
 * @param signal - Aborts the request
 */
export async function hasTrustedRepositoryLink(
  orgSlug: string,
  project: string,
  signal?: AbortSignal,
): Promise<boolean> {
  const links = await listRepositoryLinks(orgSlug, project, signal);
  return links.some(
    ({ source }) => (LINK_PRIORITY[source] ?? 0) >= CLI_LINK_PRIORITY,
  );
}

/**
 * Sort linked projects strongest link first. Projects with equally strong
 * links keep their order.
 *
 * @param projects - Linked projects, such as those of several organizations
 * @returns A sorted copy
 */
export function sortByLinkStrength<T extends { source: string }>(
  projects: T[],
): T[] {
  const priority = (p: T) => LINK_PRIORITY[p.source] ?? 0;
  return projects.toSorted((a, b) => priority(b) - priority(a));
}

/** Leading `./` and `/` of a source root, which do not change the path. */
const LEADING_ROOT_RE = /^(?:\.\/|\/)+/;

/**
 * Length of the deepest source root that contains `prefix`, or -1 when none
 * does. A root contains the directory when the directory is the root or
 * inside it, and `""` is the repository root.
 */
function deepestRootLength(sourceRoots: string[], prefix: string): number {
  let deepest = -1;
  for (const sourceRoot of sourceRoots) {
    const root = sourceRoot.replace(LEADING_ROOT_RE, "");
    const dir = root === "" || root.endsWith("/") ? root : `${root}/`;
    if (prefix.startsWith(dir) && dir.length > deepest) {
      deepest = dir.length;
    }
  }
  return deepest;
}

/**
 * Keep the linked projects that own a directory of a monorepo.
 *
 * Code mappings name the part of the repository each project's code lives
 * in. The projects whose source roots contain the directory most closely
 * win. When no project has a source root that contains it, all projects
 * stay, in their order.
 *
 * @param projects - Linked projects, strongest link first
 * @param prefix - Directory inside the work tree, such as `packages/web/`
 *   (`""` is the root)
 * @returns The projects that own the directory, in their order
 */
export function pickProjectsForPath<
  T extends { sourceRoots?: string[] | undefined },
>(projects: T[], prefix: string): T[] {
  const depths = projects.map((p) =>
    deepestRootLength(p.sourceRoots ?? [], prefix),
  );
  const deepest = Math.max(-1, ...depths);
  return deepest < 0
    ? projects
    : projects.filter((_, i) => depths[i] === deepest);
}
