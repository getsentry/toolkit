/**
 * Cached projects that Sentry links to a repository.
 *
 * Repository-based project detection (`resolve-target.ts`) searches every
 * accessible organization for the git remote's repository. This cache keeps
 * the result per repository, including "no linked project", so later
 * commands skip that fan-out. The entries depend on the account's project
 * access, so they are cleared when the active account changes, and
 * `--fresh` skips reading them.
 */

import {
  array,
  type InferOutput,
  looseObject,
  optional,
  safeParse,
  string,
} from "valibot";

import { invocationState } from "../env.js";
import { getDatabase, recordCacheHit } from "./index.js";
import { runUpsert } from "./utils.js";

/** How long a cached repository lookup stays fresh. */
export const REPO_PROJECT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

/** A project linked to a repository, with the organization it belongs to. */
const CachedRepoProjectSchema = looseObject({
  orgSlug: string(),
  orgName: string(),
  id: string(),
  slug: string(),
  source: string(),
  sourceRoots: optional(array(string())),
});

/** A project linked to a repository, with the organization it belongs to. */
export type CachedRepoProject = InferOutput<typeof CachedRepoProjectSchema>;

type RepoProjectCacheRow = {
  projects_json: string;
  cached_at: number;
};

const repoProjectCacheState = invocationState(() => ({ readDisabled: false }));

/** Skip reading the cache for the rest of this invocation (`--fresh`). */
export function disableRepoProjectCache(): void {
  repoProjectCacheState().readDisabled = true;
}

/** Repository names match case-insensitively, as `isSameRepository` does. */
function cacheKey(repoName: string): string {
  return repoName.toLowerCase();
}

/**
 * Read the cached projects linked to a repository.
 *
 * @param repoName - Repository path from the git remote (`owner/repo`)
 * @returns The projects (empty when the repository has none), or undefined
 *   on a miss, a stale entry, a corrupt entry, or `--fresh`
 */
export function getCachedRepoProjects(
  repoName: string,
): CachedRepoProject[] | undefined {
  if (repoProjectCacheState().readDisabled) {
    return;
  }
  const row = getDatabase()
    .query(
      "SELECT projects_json, cached_at FROM repo_project_cache WHERE repo_name = ?",
    )
    .get(cacheKey(repoName)) as RepoProjectCacheRow | undefined;
  if (!row || Date.now() - row.cached_at > REPO_PROJECT_CACHE_TTL_MS) {
    recordCacheHit("repo_project", false);
    return;
  }
  let json: unknown;
  try {
    json = JSON.parse(row.projects_json);
  } catch {
    recordCacheHit("repo_project", false);
    return;
  }
  const parsed = safeParse(array(CachedRepoProjectSchema), json);
  recordCacheHit("repo_project", parsed.success);
  return parsed.success ? parsed.output : undefined;
}

/**
 * Store the projects linked to a repository, replacing the previous entry.
 *
 * @param repoName - Repository path from the git remote (`owner/repo`)
 * @param projects - Linked projects, empty when the repository has none
 */
export function setCachedRepoProjects(
  repoName: string,
  projects: CachedRepoProject[],
): void {
  runUpsert(
    getDatabase(),
    "repo_project_cache",
    {
      repo_name: cacheKey(repoName),
      projects_json: JSON.stringify(projects),
      cached_at: Date.now(),
    },
    ["repo_name"],
  );
}

/** Clear every cached repository lookup (on account change). */
export function clearRepoProjectCache(): void {
  getDatabase().query("DELETE FROM repo_project_cache").run();
}
