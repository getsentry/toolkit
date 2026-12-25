/**
 * Save the projects the CLI found from a DSN as links to the checkout's
 * repository in Sentry.
 *
 * A DSN in the code is a confident sign of which project a repository
 * belongs to. Linking them with the `cli` source lets the next lookup by
 * repository find the project at once, and lets Seer, stack trace linking,
 * and other Sentry features use the link. Guesses, such as a project found
 * from the directory name, are never saved.
 *
 * Callers don't await it, so it runs alongside the command, and its
 * requests are aborted when the command finishes (see
 * `background-requests.ts`), so the process never stays up for it. Each
 * project and repository pair is checked at most once a week, and every
 * failure or abort is skipped quietly and tried again on a later run.
 *
 * @module
 */

import {
  findSentryRepository,
  linkProjectToRepository,
} from "./api/repositories.js";
import { getBackgroundSignal } from "./background-requests.js";
import { getDatabase } from "./db/index.js";
import { ApiError } from "./errors.js";
import { clearRepoProjectCache } from "./db/repo-project-cache.js";
import { getMetadata, setMetadata } from "./db/utils.js";
import { isPersistenceDisabled } from "./env.js";
import { inferRepositoryName } from "./git.js";
import { logger } from "./logger.js";
import { getApiBaseUrl } from "./sentry-client.js";
import { isSentrySaasUrl } from "./sentry-urls.js";

const log = logger.withTag("repository-link");

/** How long a checked project and repository pair is not checked again. */
const REPOSITORY_LINK_RECHECK_MS = 7 * 24 * 60 * 60 * 1000;

/** Client errors that can pass by themselves, so a later run tries again. */
const RETRYABLE_CLIENT_STATUSES = new Set([401, 408, 429]);

/** A project found from a DSN. */
type DsnProject = {
  org: string;
  project: string;
  projectId?: number | undefined;
};

/**
 * Link each project to the repository of the checkout at `cwd`, unless it
 * is already linked or was checked in the last week.
 *
 * Only sentry.io is supported: an older self-hosted server would ignore the
 * `cli` source and save the link as one a person made.
 *
 * Never rejects, so callers can start it without awaiting it.
 *
 * @param cwd - Directory of the checkout
 * @param projects - Projects found from DSNs in that checkout
 */
export async function saveRepositoryLinks(
  cwd: string,
  projects: DsnProject[],
): Promise<void> {
  try {
    if (
      projects.length === 0 ||
      isPersistenceDisabled() ||
      !isSentrySaasUrl(getApiBaseUrl())
    ) {
      return;
    }
    const repo = inferRepositoryName(cwd);
    if (!repo) {
      return;
    }

    const db = getDatabase();
    const keyOf = (p: DsnProject) =>
      `repo_link.${repo.name.toLowerCase()}.${p.org}/${p.projectId ?? p.project}`;
    const checked = getMetadata(db, projects.map(keyOf), "cache_metadata");
    const due = projects.filter(
      (p) =>
        Date.now() - Number(checked.get(keyOf(p)) ?? 0) >=
        REPOSITORY_LINK_RECHECK_MS,
    );

    const signal = getBackgroundSignal();
    // Projects of one organization share the lookup of its repository.
    const lookups = new Map<string, ReturnType<typeof findSentryRepository>>();
    await Promise.all(
      due.map(async (p) => {
        const lookup =
          lookups.get(p.org) ??
          findSentryRepository(p.org, repo.name, ["projects"], signal);
        lookups.set(p.org, lookup);
        if (await saveRepositoryLink(repo.name, p, lookup, signal)) {
          setMetadata(db, { [keyOf(p)]: String(Date.now()) }, "cache_metadata");
        }
      }),
    );
  } catch (error) {
    log.debug(`Could not save repository links for "${cwd}"`, error);
  }
}

/**
 * Link one project to the repository when Sentry knows the repository and
 * does not link the project to it yet.
 *
 * @param lookup - The repository in the project's organization
 * @returns Whether the pair is settled: linked, already linked, or not
 *   linkable, such as without `project:write` (a 4xx). False after an error
 *   worth retrying on a later run: a server or network error, an expired
 *   login (401), a timeout (408), or a rate limit (429).
 */
async function saveRepositoryLink(
  repoName: string,
  p: DsnProject,
  lookup: ReturnType<typeof findSentryRepository>,
  signal: AbortSignal,
): Promise<boolean> {
  try {
    const { match } = await lookup;
    if (!match) {
      return true;
    }
    const linked = Array.isArray(match["projects"]) ? match["projects"] : [];
    const isLinked = linked.some(
      (l: { id?: unknown; slug?: unknown }) =>
        l.id === String(p.projectId) || l.slug === p.project,
    );
    if (isLinked) {
      return true;
    }
    await linkProjectToRepository(p.org, p.project, match.id, signal);
    clearRepoProjectCache();
    log.debug(`Linked '${p.org}/${p.project}' to repository "${repoName}"`);
    return true;
  } catch (error) {
    log.debug(
      `Could not link '${p.org}/${p.project}' to repository "${repoName}"`,
      error,
    );
    return (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      !RETRYABLE_CLIENT_STATUSES.has(error.status)
    );
  }
}
