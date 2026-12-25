/**
 * Save the project the CLI found from a DSN as a link to the checkout's
 * repository in Sentry.
 *
 * A DSN in the code is a confident sign of which project a repository
 * belongs to. Linking them with the `cli` source lets the next lookup by
 * repository find the project at once, and lets Seer and other Sentry
 * features use the link. Guesses, such as a project found from the directory
 * name, are never saved. A DSN copied from another project is the other way to
 * get it wrong, so a project that a person or the CLI already linked to a
 * different repository is left alone.
 *
 * Only commands that send something about this checkout to the project link
 * it: the uploads and `release create`. A link changes the project for
 * everyone in the organization, so a command that only reads must not call
 * this, and target resolution, which they share, must not either.
 *
 * Callers don't await it, so it runs alongside the command, and its
 * requests are aborted when the command finishes (see
 * `background-requests.ts`), so the process never stays up for it. Each
 * project and repository pair is checked at most once a week, and every
 * failure or abort is skipped quietly and tried again on a later run.
 *
 * @module
 */

import { getProject } from "./api/projects.js";
import {
  findSentryRepository,
  hasTrustedRepositoryLink,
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
import type { ResolvedTarget } from "./resolve-target.js";
import { getApiBaseUrl } from "./sentry-client.js";
import { isSentrySaasUrl } from "./sentry-urls.js";
import { isAllDigits } from "./utils.js";

const log = logger.withTag("repository-link");

/** How long a checked project and repository pair is not checked again. */
const REPOSITORY_LINK_RECHECK_MS = 7 * 24 * 60 * 60 * 1000;

/** Client errors that can pass by themselves, so a later run tries again. */
const RETRYABLE_CLIENT_STATUSES = new Set([401, 408, 429]);

/** The project a command writes to, and whether a DSN named it. */
type LinkTarget = Pick<
  ResolvedTarget,
  "org" | "project" | "projectId" | "fromDsn"
>;

/**
 * Link the project to the repository of the checkout at `cwd`, and say so,
 * unless it is already linked or was checked in the last week. Does nothing
 * for a project that no DSN named.
 *
 * Only sentry.io is supported: an older self-hosted server would ignore the
 * `cli` source and save the link as one a person made.
 *
 * Never rejects, so callers can start it without awaiting it.
 *
 * @param cwd - Directory of the checkout
 * @param target - Project that `resolveOrgAndProject` found for `cwd`
 */
export async function saveRepositoryLink(
  cwd: string,
  target: LinkTarget,
): Promise<void> {
  try {
    if (
      !target.fromDsn ||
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
    const key = `repo_link.${repo.name.toLowerCase()}.${target.org}/${target.projectId ?? target.project}`;
    const checked = getMetadata(db, [key], "cache_metadata").get(key);
    if (Date.now() - Number(checked ?? 0) < REPOSITORY_LINK_RECHECK_MS) {
      return;
    }
    if (await linkToRepository(repo.name, target, getBackgroundSignal())) {
      setMetadata(db, { [key]: String(Date.now()) }, "cache_metadata");
    }
  } catch (error) {
    log.debug(`Could not save the repository link for "${cwd}"`, error);
  }
}

/**
 * Link a project to the repository when Sentry knows the repository and
 * does not link the project to it yet.
 *
 * @returns Whether the pair is settled: linked, already linked, or not
 *   linkable, such as without `project:write` (a 4xx). False after an error
 *   worth retrying on a later run: a server or network error, an expired
 *   login (401), a timeout (408), or a rate limit (429).
 */
async function linkToRepository(
  repoName: string,
  target: LinkTarget,
  signal: AbortSignal,
): Promise<boolean> {
  try {
    const { match } = await findSentryRepository(
      target.org,
      repoName,
      ["projects"],
      signal,
    );
    if (!match) {
      return true;
    }
    const linked = Array.isArray(match["projects"]) ? match["projects"] : [];
    const isLinked = linked.some(
      (l: { id?: unknown; slug?: unknown }) =>
        l.id === String(target.projectId) || l.slug === target.project,
    );
    if (isLinked) {
      return true;
    }
    if (await hasTrustedRepositoryLink(target.org, target.project, signal)) {
      log.debug(
        `Not linking '${target.org}/${target.project}' to repository "${repoName}": it is linked to another one`,
      );
      return true;
    }
    // A DSN holds the project's ID; the message names the project instead.
    const project = isAllDigits(target.project)
      ? (await getProject(target.org, target.project)).slug
      : target.project;
    await linkProjectToRepository(target.org, project, match.id, signal);
    clearRepoProjectCache();
    log.info(
      `Linked project '${target.org}/${project}' to repository '${repoName}' in Sentry`,
    );
    return true;
  } catch (error) {
    log.debug(
      `Could not link '${target.org}/${target.project}' to repository "${repoName}"`,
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
