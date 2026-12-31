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
 * different repository is left alone, and so are the projects of a checkout
 * whose DSNs name several.
 *
 * Target resolution calls this, so any command can add a link, which changes
 * the project for everyone in the organization. That's why it prints the
 * link with the command that undoes it, and why `project unlink` is
 * remembered: this machine does not link that pair again.
 *
 * Callers don't await it, so it runs alongside the command, and its lookups
 * are aborted when the command finishes (see `background-requests.ts`). Only
 * a link that is already being saved holds the process up. Each project and
 * repository pair is checked at most once a week, and every failure or abort
 * is skipped quietly and tried again on a later run.
 *
 * @module
 */

import { sentry } from "./app-identity.js";
import { getProject } from "./api/projects.js";
import {
  findSentryRepository,
  hasTrustedRepositoryLink,
  linkProjectToRepository,
} from "./api/repositories.js";
import {
  getBackgroundSignal,
  runBackgroundWrite,
} from "./background-requests.js";
import { getOnOffPreference } from "./db/defaults.js";
import { getDatabase } from "./db/index.js";
import { detectAllDsns } from "./dsn/index.js";
import { ApiError } from "./errors.js";
import { clearRepoProjectCache } from "./db/repo-project-cache.js";
import { getMetadata, setMetadata } from "./db/utils.js";
import { isDryRun, isPersistenceDisabled } from "./env.js";
import { inferRepositoryName } from "./git.js";
import { logger } from "./logger.js";
import type { ResolvedTarget } from "./resolve-target.js";
import { getApiBaseUrl } from "./sentry-client.js";
import { isSentrySaasUrl } from "./sentry-urls.js";
import { isAllDigits } from "./utils.js";

const log = logger.withTag("repository-link");

/** How long a checked project and repository pair is not checked again. */
const REPOSITORY_LINK_RECHECK_MS = 7 * 24 * 60 * 60 * 1000;

/** How long saving a link may hold up a command that has finished. */
const SAVE_TIMEOUT_MS = 5000;

/** Client errors that can pass by themselves, so a later run tries again. */
const RETRYABLE_CLIENT_STATUSES = new Set([401, 408, 429]);

/** A project found from a DSN. */
type LinkTarget = Pick<ResolvedTarget, "org" | "project" | "projectId">;

/** Key of an unlinked pair. Unlike slugs and names, IDs never change. */
function unlinkedKey(projectId: string, repositoryId: string): string {
  return `repo_unlinked.${projectId}.${repositoryId}`;
}

/**
 * Remember that the user unlinked a project from a repository, so this
 * machine does not link them again.
 *
 * @param projectId - Numeric project ID
 * @param repositoryId - Sentry repository ID
 */
export function rememberUnlink(projectId: string, repositoryId: string): void {
  setMetadata(getDatabase(), {
    [unlinkedKey(projectId, repositoryId)]: String(Date.now()),
  });
}

/** Whether the user unlinked the pair on this machine. */
function wasUnlinked(projectId: string, repositoryId: string): boolean {
  const key = unlinkedKey(projectId, repositoryId);
  return getMetadata(getDatabase(), [key]).has(key);
}

/**
 * Link the project to the repository of the checkout at `cwd`, and say so,
 * unless it is already linked, was unlinked here, or was checked in the last
 * week. Does nothing with `--dry-run` or `sentry cli defaults auto-link off`.
 *
 * Only sentry.io is supported: an older self-hosted server would ignore the
 * `cli` source and save the link as one a person made.
 *
 * Never rejects, so callers can start it without awaiting it.
 *
 * @param cwd - Directory of the checkout
 * @param target - Project that a DSN in the checkout names
 */
export async function saveRepositoryLink(
  cwd: string,
  target: LinkTarget,
): Promise<void> {
  try {
    if (
      isDryRun() ||
      isPersistenceDisabled() ||
      !isSentrySaasUrl(getApiBaseUrl()) ||
      getOnOffPreference("auto-link") === false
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
    if (await linkToRepository(cwd, repo.name, target, getBackgroundSignal())) {
      setMetadata(db, { [key]: String(Date.now()) }, "cache_metadata");
    }
  } catch (error) {
    log.debug(`Could not save the repository link for "${cwd}"`, error);
  }
}

/**
 * Whether the DSNs in the checkout all name `target`. With several, some
 * may be copies, such as in fixtures and docs. A DSN from the `SENTRY_DSN`
 * environment variable says nothing about the checkout, so it doesn't count.
 */
async function isOnlyProject(
  cwd: string,
  target: LinkTarget,
): Promise<boolean> {
  const { all } = await detectAllDsns(cwd);
  const projects = new Set(
    all
      .filter(({ source }) => source !== "env")
      .map(({ projectId }) => projectId),
  );
  return (
    projects.size === 1 &&
    (target.projectId === undefined || projects.has(String(target.projectId)))
  );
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
  cwd: string,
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
    if (!(await isOnlyProject(cwd, target))) {
      log.debug(
        `Not linking '${target.org}/${target.project}' to repository "${repoName}": the DSNs in the checkout don't all name it`,
      );
      return true;
    }
    // A DSN holds the project's ID; the message names the project instead.
    const project =
      isAllDigits(target.project) || target.projectId === undefined
        ? await getProject(target.org, target.project)
        : { id: String(target.projectId), slug: target.project };
    if (wasUnlinked(project.id, match.id)) {
      return true;
    }
    signal.throwIfAborted();
    await runBackgroundWrite(async () => {
      await linkProjectToRepository(
        target.org,
        project.slug,
        match.id,
        AbortSignal.timeout(SAVE_TIMEOUT_MS),
      );
      clearRepoProjectCache();
      const name = `${target.org}/${project.slug}`;
      log.info(
        `Linked project '${name}' to repository '${repoName}' in Sentry. To undo: ${sentry`project unlink ${name} ${repoName} --yes`}`,
      );
    });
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
