/**
 * Target Resolution
 *
 * Shared utilities for resolving organization and project context from
 * various sources: CLI flags, environment variables, config defaults,
 * and DSN detection.
 *
 * Resolution priority (highest to lowest):
 * 1. Explicit CLI flags
 * 2. SENTRY_ORG / SENTRY_PROJECT environment variables
 * 3. `.sentryclirc` config file (walked up from CWD, merged with global)
 * 4. DSN auto-detection (source code, .env files, environment variables)
 * 5. Config defaults (SQLite) for a project; org-only lookups check the
 *    default org before DSNs
 * 6. Projects linked in Sentry to the git remote's repository
 * 7. Directory name inference (matches project slugs with word boundaries)
 */

import { basename } from "node:path";
import pLimit from "p-limit";
import type {
  CachedProject,
  SentryOrganization,
  SentryProject,
} from "../types/index.js";
import {
  findProjectByDsn,
  findProjectsByPattern,
  findProjectsBySlug,
  findRepositoryProjects,
  getProject,
  listOrganizations,
  listOrganizationsUncached,
  listProjects,
  listProjectsPaginated,
  ORG_FANOUT_CONCURRENCY,
  type ProjectWithOrg,
  resolveOrgDisplayName,
} from "./api-client.js";
import { pickProjectsForPath, sortByLinkStrength } from "./api/repositories.js";
import { sentry } from "./app-identity.js";
import {
  looksLikeIssueShortId,
  type ParsedOrgProject,
  parseOrgProjectArg,
} from "./arg-parsing.js";
import { getAuthToken, isAuthenticated } from "./db/auth.js";
import {
  getDefaultOrganization,
  getDefaultProject,
  setDefaultOrganization,
  setDefaultProject,
} from "./db/defaults.js";
import { getCachedDsn, setCachedDsn } from "./db/dsn-cache.js";
import {
  type CachedRepoProject,
  getCachedRepoProjects,
  setCachedRepoProjects,
} from "./db/repo-project-cache.js";
import {
  getCachedProject,
  getCachedProjectByDsnKey,
  getCachedProjectById,
  getCachedProjectBySlug,
  setCachedProject,
  setCachedProjectByDsnKey,
} from "./db/project-cache.js";
import { getOrgByNumericId } from "./db/regions.js";
import type { DetectedDsn, DsnDetectionResult } from "./dsn/index.js";
import {
  createDetectedDsn,
  detectAllDsns,
  detectDsn,
  findProjectRoot,
  formatMultipleProjectsFooter,
  getDsnSourceDescription,
} from "./dsn/index.js";
import { getEnv } from "./env.js";
import {
  ApiError,
  CliError,
  ContextError,
  ResolutionError,
  ValidationError,
  withAuthGuard,
} from "./errors.js";
import { mapBounded } from "./fan-out.js";
import { saveRepositoryLink } from "./repository-link.js";
import { fuzzyMatch } from "./fuzzy.js";
import { getWorkTreePrefix, inferRepositoryName } from "./git.js";
import { canShowSelectPrompt, selectWithFilter } from "./select-prompt.js";
import { refuseLocal } from "./local-server.js";
import { serverOf } from "./org-server.js";
import { logger } from "./logger.js";
import { resolveEffectiveOrg } from "./region.js";
import { CONFIG_FILENAME, loadSentryCliRc } from "./sentryclirc.js";
import { getTargetScope } from "./target-scope.js";
import { setOrgProjectContext, withTracingSpan } from "./telemetry.js";
import { parseSntrysClaim } from "./token-claims.js";
import { isAllDigits, shellQuote } from "./utils.js";

const log = logger.withTag("resolve-target");

/**
 * Set telemetry context from a resolved target and return it.
 * Eliminates boilerplate — every resolution function can call this on success.
 */
function withTelemetryContext<T extends { org: string; project?: string }>(
  result: T,
): T {
  setOrgProjectContext([result.org], result.project ? [result.project] : []);
  return result;
}

/**
 * Convert a string or numeric ID to a positive integer, or `undefined` if the
 * value is absent, non-numeric, or not a positive integer.
 *
 * Sentry project/org IDs are always positive integers, so `0` and negative
 * values are treated as absent rather than valid IDs.
 */
export function toNumericId(
  id: string | number | null | undefined,
): number | undefined {
  if (id === null || id === undefined) {
    return;
  }
  const n = Number(id);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

/**
 * Resolved organization and project target for API calls.
 */
export type ResolvedTarget = {
  /** Organization slug for API calls */
  org: string;
  /** Project slug for API calls */
  project: string;
  /** Numeric project ID for API query params (avoids "not actively selected" errors) */
  projectId?: number | undefined;
  /** Human-readable org name (falls back to slug) */
  orgDisplay: string;
  /** Human-readable project name (falls back to slug) */
  projectDisplay: string;
  /** Source description if auto-detected (e.g., ".env.local", "src/index.ts") */
  detectedFrom?: string | undefined;
  /** Package path in monorepo (e.g., "packages/frontend") */
  packagePath?: string | undefined;
  /** Full project data when already fetched (avoids redundant getProject re-fetch) */
  projectData?: SentryProject;
};

/**
 * Resolve canonical slugs for consumers that display targets or key cursor
 * history by them. Target discovery may return numeric API identifiers; this
 * opt-in step keeps the existing discovery paths free of extra API calls.
 *
 * Reuses project metadata and caches before fetching missing identity. Lookup
 * failures propagate so callers cannot accidentally display an unresolved ID.
 */
export async function resolveTargetSlugs(
  target: ResolvedTarget,
): Promise<ResolvedTarget> {
  const numericOrg = isAllDigits(target.org);
  const numericProject = isAllDigits(target.project);
  if (!(numericOrg || numericProject)) {
    return target;
  }

  const cachedOrg = numericOrg ? getOrgByNumericId(target.org) : undefined;
  const org =
    target.projectData?.organization?.slug ?? cachedOrg?.slug ?? target.org;
  const hasOrgSlug =
    !numericOrg || !!target.projectData?.organization || !!cachedOrg;
  const project = target.projectData?.slug ?? target.project;
  if (hasOrgSlug && (!numericProject || target.projectData)) {
    return {
      ...target,
      org,
      project,
      orgDisplay: resolveOrgDisplayName(
        org,
        target.projectData?.organization?.name,
      ),
      projectDisplay: target.projectData?.name ?? target.projectDisplay,
    };
  }

  const cached = getCachedTargetProject(target, org);
  if (cached) {
    return {
      ...target,
      org: cached.orgSlug,
      project: cached.projectSlug,
      orgDisplay: cached.orgName,
      projectDisplay: cached.projectName,
    };
  }

  const info = await getProject(org, project);
  const resolvedOrg = info.organization?.slug ?? (hasOrgSlug ? org : undefined);
  if (!resolvedOrg) {
    throw new ResolutionError(
      "Organization",
      "could not be resolved to a slug",
      sentry`org list`,
    );
  }
  cacheResolvedProject(info, org, project);
  return {
    ...target,
    org: resolvedOrg,
    project: info.slug,
    orgDisplay: resolveOrgDisplayName(resolvedOrg, info.organization?.name),
    projectDisplay: info.name,
    projectData: info,
  };
}

/**
 * Resolve the slugs of targets that carry numeric IDs, for display and
 * aliases, while the IDs already serve the API calls. Start it before the
 * fetch so the lookups run alongside it. It never rejects: a target whose
 * lookup fails keeps its IDs. Resolved slugs are cached, so later runs need
 * no lookup.
 *
 * @returns A function from a target to its named version
 */
export async function nameTargets(
  targets: readonly ResolvedTarget[],
): Promise<(target: ResolvedTarget) => ResolvedTarget> {
  const limit = pLimit(ORG_FANOUT_CONCURRENCY);
  const named = await Promise.all(
    targets.map((target) =>
      limit(async () => {
        try {
          return await resolveTargetSlugs(target);
        } catch (error) {
          log.debug(
            `Failed to resolve slugs for ${target.org}/${target.project}`,
            error,
          );
          return target;
        }
      }),
    ),
  );
  const key = (t: ResolvedTarget) => `${t.org}/${t.project}`;
  const byKey = new Map(targets.map((t, i) => [key(t), named[i] ?? t]));
  return (target) => byKey.get(key(target)) ?? target;
}

/**
 * Rebuild a DSN detection footer from the named targets, leaving out the
 * targets whose fetch failed, so it lists only the projects the command
 * showed. Other footers, such as a project search footer, stay as they are.
 */
export function nameFooter(
  footer: string | undefined,
  targets: readonly ResolvedTarget[],
  failed: readonly ResolvedTarget[],
  name: (target: ResolvedTarget) => ResolvedTarget,
): string | undefined {
  if (!footer || footer !== formatMultipleProjectsFooter(targets)) {
    return footer;
  }
  const shown = targets.filter((t) => !failed.includes(t));
  return formatMultipleProjectsFooter(shown.map(name)) || undefined;
}

/** Look up project identity across numeric-key and discovery caches. */
function getCachedTargetProject(
  target: ResolvedTarget,
  org: string,
): CachedProject | undefined {
  const projectId =
    target.projectData?.id ??
    target.projectId?.toString() ??
    (isAllDigits(target.project) ? target.project : undefined);
  return projectId
    ? (getCachedProject(target.org, projectId) ??
        getCachedProjectById(org, projectId))
    : undefined;
}

/**
 * Result of resolving all targets (for monorepo-aware commands).
 */
export type ResolvedTargets = {
  /** All resolved targets */
  targets: ResolvedTarget[];
  /** Footer message to display if multiple projects detected */
  footer?: string | undefined;
  /** Number of self-hosted DSNs that were detected but couldn't be resolved */
  skippedSelfHosted?: number | undefined;
  /** All detected DSNs (for fingerprinting in alias cache) */
  detectedDsns?: DetectedDsn[];
};

/**
 * Resolved organization for API calls (without project).
 */
export type ResolvedOrg = {
  /** Organization slug for API calls */
  org: string;
  /** Source description if auto-detected */
  detectedFrom?: string | undefined;
};

/**
 * Options for resolving org and project.
 */
export type ResolveOptions = {
  /** Organization slug */
  org?: string | undefined;
  /** Project slug */
  project?: string | undefined;
  /** Current working directory for DSN detection */
  cwd: string;
  /** Usage hint shown when only one of org/project is provided */
  usageHint?: string;
  /** Format a retry command for an explicit org/project candidate after detection fails. */
  formatRecoveryCommand?: ((target: string) => string) | undefined;
  /**
   * Whether an interactive org/project picker may be shown when auto-detection
   * fails. Only consulted by {@link resolveOrgProjectOrGuide}. When omitted, it
   * is inferred from whether stdin **and** stdout are TTYs (so piped/`--json`
   * invocations never block on a prompt).
   */
  interactive?: boolean;
};

/**
 * Options for resolving org only.
 */
export type ResolveOrgOptions = {
  /** Organization slug */
  org?: string | undefined;
  /** Current working directory for DSN detection */
  cwd: string;
};

/**
 * Resolve organization and project from DSN detection, the same way
 * {@link resolveAllTargets} resolves each detected DSN.
 *
 * A SaaS DSN already encodes org+project identity, so it never makes a
 * discovery API call: it returns cached slugs when available and otherwise
 * builds the target from the DSN's numeric IDs (valid API identifiers). A
 * DSN without an org ID (self-hosted) is looked up by its public key.
 *
 * @param cwd - Current working directory to search for DSN
 * @returns Resolved target with org/project info, or null if DSN not found
 *   or not resolved
 */
export async function resolveFromDsn(
  cwd: string,
): Promise<ResolvedTarget | null> {
  const dsn = await detectDsn(cwd);
  return dsn?.projectId ? await resolveDsnToTarget(dsn) : null;
}

/**
 * Resolve the organization and project of a DSN string, such as one from
 * `--dsn` or `SENTRY_DSN`, the same way {@link resolveFromDsn} resolves a
 * detected one.
 *
 * @returns The target, or null when the DSN is invalid or not resolved
 */
export async function resolveDsnTarget(
  raw: string,
): Promise<ResolvedTarget | null> {
  const dsn = createDetectedDsn(raw, "config", "DSN");
  return dsn ? await resolveDsnToTarget(dsn) : null;
}

/**
 * Build a {@link ResolvedTarget} from an org slug and a DSN's numeric project
 * ID, without a project lookup. The project ID is a valid API identifier.
 */
function dsnTargetFromNumericIds(
  org: string,
  projectId: string,
  detectedFrom: string,
  packagePath?: string,
): ResolvedTarget {
  return {
    org,
    project: projectId,
    projectId: toNumericId(projectId),
    orgDisplay: org,
    projectDisplay: projectId,
    detectedFrom,
    packagePath,
  };
}

/**
 * Resolve organization only from DSN detection.
 *
 * @param cwd - Current working directory to search for DSN
 * @returns Resolved org info, or null if DSN not found
 */
export async function resolveOrgFromDsn(
  cwd: string,
): Promise<ResolvedOrg | null> {
  const dsn = await detectDsn(cwd);
  if (!dsn?.orgId) {
    return null;
  }

  const detectedFrom = getDsnSourceDescription(dsn);

  // Check cache for org slug (only if we have both org and project IDs)
  if (dsn.projectId) {
    const cached = getCachedProject(dsn.orgId, dsn.projectId);
    if (cached) {
      return {
        org: cached.orgSlug,
        detectedFrom,
      };
    }
  }

  // Fall back to numeric org ID (API accepts both slug and numeric ID)
  return {
    org: dsn.orgId,
    detectedFrom,
  };
}

/**
 * Normalize a bare numeric org ID to an org slug.
 *
 * When the project cache is cold, resolveOrgFromDsn returns the raw numeric
 * org ID from the DSN host (e.g., "1169445"). Many API endpoints reject
 * numeric IDs (dashboards return 404/403). This resolves them:
 *
 * 1. Local DB cache lookup (getOrgByNumericId — fast, no API call)
 * 2. Refresh org list via listOrganizationsUncached to populate mapping
 * 3. Falls back to original ID only if the refresh itself fails (offline,
 *    not authenticated), so the downstream API call reports the real error
 *
 * Returns `null` when the org list was fetched but none of the user's orgs
 * has this numeric ID. That happens for placeholder DSNs copied from docs or
 * examples (e.g. `o123.ingest.sentry.io/456`); using the raw ID would send a
 * nonexistent org to the API and fail with a confusing 404 (CLI-T6).
 *
 * Non-numeric identifiers (already slugs) are returned unchanged.
 *
 * @param orgId - Raw org identifier from DSN (numeric ID or slug)
 * @returns Org slug for API calls, or null if no accessible org matches
 */
async function normalizeNumericOrg(orgId: string): Promise<string | null> {
  if (!isAllDigits(orgId)) {
    return orgId;
  }

  // Fast path: check local DB cache for numeric ID → slug mapping
  const cached = getOrgByNumericId(orgId);
  if (cached) {
    return cached.slug;
  }

  // Slow path: fetch org list to populate numeric ID → slug mapping.
  // resolveEffectiveOrg doesn't handle bare numeric IDs (only o-prefixed),
  // so we do a targeted refresh via listOrganizationsUncached().
  let organizations: { id: string; slug: string }[];
  try {
    organizations = await listOrganizationsUncached();
  } catch (error) {
    // Can't verify membership (offline, not authenticated): keep the raw ID
    // so the downstream API call reports the real error.
    log.debug(
      `Org list refresh failed while resolving org ID '${orgId}'`,
      error,
    );
    return orgId;
  }

  // Match against the fetched list itself: listOrganizationsUncached skips
  // writing the ID → slug cache when a region can't be verified, so a cache
  // miss alone doesn't prove the org is inaccessible.
  const match = organizations.find((org) => String(org.id) === orgId);
  if (match) {
    return match.slug;
  }
  const afterRefresh = getOrgByNumericId(orgId);
  if (afterRefresh) {
    return afterRefresh.slug;
  }
  // The full membership list was fetched and has no org with this ID, so the
  // user can't access it (e.g. a placeholder DSN like o123.ingest.sentry.io).
  return null;
}

/**
 * Resolve a DSN without orgId by asking the user's organizations for it
 * (see {@link findProjectByDsn}).
 *
 * @param dsn - Detected DSN (must have publicKey)
 * @returns Resolved target or null if resolution failed
 */
async function resolveDsnByPublicKey(
  dsn: DetectedDsn,
): Promise<ResolvedTarget | null> {
  const detectedFrom = getDsnSourceDescription(dsn);

  // Check cache first (keyed by publicKey for DSNs without orgId)
  const cached = getCachedProjectByDsnKey(dsn.publicKey);
  if (cached) {
    return {
      org: cached.orgSlug,
      project: cached.projectSlug,
      projectId: toNumericId(cached.projectId),
      orgDisplay: cached.orgName,
      projectDisplay: cached.projectName,
      detectedFrom,
      packagePath: dsn.packagePath,
    };
  }

  // Cache miss — search for project by DSN public key
  const result = await withAuthGuard(async () => {
    const projectInfo = await findProjectByDsn(dsn.raw, dsn.publicKey);

    if (!projectInfo) {
      return null;
    }

    if (projectInfo.organization) {
      const orgName = resolveOrgDisplayName(
        projectInfo.organization.slug,
        projectInfo.organization.name,
      );
      setCachedProjectByDsnKey(dsn.publicKey, {
        orgSlug: projectInfo.organization.slug,
        orgName,
        projectSlug: projectInfo.slug,
        projectName: projectInfo.name,
        projectId: projectInfo.id,
      });

      return {
        org: projectInfo.organization.slug,
        project: projectInfo.slug,
        projectId: toNumericId(projectInfo.id),
        orgDisplay: orgName,
        projectDisplay: projectInfo.name,
        detectedFrom,
        packagePath: dsn.packagePath,
      };
    }

    // Project found but no org info - unusual but handle gracefully
    return null;
  });
  return result.ok ? result.value : null;
}

/**
 * Resolve a single detected DSN to a ResolvedTarget.
 *
 * Supports two resolution paths:
 * 1. DSNs with orgId: the DSN already encodes org+project identity, so no
 *    discovery API call is made — cached slugs are used when available,
 *    otherwise the target is built from the DSN's numeric IDs.
 * 2. DSNs without orgId: Use findProjectByDsn() API
 *
 * @param dsn - Detected DSN to resolve
 * @returns Resolved target or null if resolution failed
 */
async function resolveDsnToTarget(
  dsn: DetectedDsn,
): Promise<ResolvedTarget | null> {
  // For DSNs without orgId (self-hosted or some SaaS patterns),
  // resolve by searching for the project via DSN public key
  if (!dsn.orgId) {
    return await resolveDsnByPublicKey(dsn);
  }

  const orgId = dsn.orgId;
  const { projectId: dsnProjectId, packagePath } = dsn;
  const detectedFrom = getDsnSourceDescription(dsn);

  // Resolution the DSN detection layer already surfaced (dsn_cache) — no lookup.
  if (dsn.resolved) {
    return {
      org: dsn.resolved.orgSlug,
      project: dsn.resolved.projectSlug,
      projectId: toNumericId(dsnProjectId),
      orgDisplay: dsn.resolved.orgName,
      projectDisplay: dsn.resolved.projectName,
      detectedFrom,
      packagePath,
    };
  }

  // Locally cached slugs — no lookup.
  const cached = getCachedProject(orgId, dsnProjectId);
  if (cached) {
    return {
      org: cached.orgSlug,
      project: cached.projectSlug,
      projectId: toNumericId(cached.projectId),
      orgDisplay: cached.orgName,
      projectDisplay: cached.projectName,
      detectedFrom,
      packagePath,
    };
  }

  // The DSN already encodes org+project identity, so skip the getProject
  // discovery call and build the target directly. Map the org ID to a slug
  // the user can access (one cached org-list call), and drop a DSN whose org
  // is none of theirs instead of sending its raw ID to the API.
  const org = await normalizeNumericOrg(orgId);
  if (org === null) {
    log.warn(
      `Ignoring organization ID '${orgId}' from ${detectedFrom}: none of your organizations has this ID`,
    );
    return null;
  }
  return dsnTargetFromNumericIds(org, dsnProjectId, detectedFrom, packagePath);
}

/** Minimum directory name length for inference (avoids matching too broadly) */
const MIN_DIR_NAME_LENGTH = 2;

/** The target from the saved org/project defaults, if both are set. */
function savedDefaultTarget(): ResolvedTarget | null {
  const org = getDefaultOrganization();
  const project = getDefaultProject();
  if (!(org && project)) {
    return null;
  }
  return {
    org,
    project,
    orgDisplay: org,
    projectDisplay: project,
    detectedFrom: `saved defaults (${sentry`cli defaults`})`,
  };
}

/**
 * Check if a directory name is valid for project inference.
 * Rejects empty strings, hidden directories, and names that are too short.
 *
 * @internal Exported for testing
 */
export function isValidDirNameForInference(dirName: string): boolean {
  if (!dirName || dirName.length < MIN_DIR_NAME_LENGTH) {
    return false;
  }
  // Reject hidden directories (starting with .) - includes ".", "..", ".git", ".env"
  if (dirName.startsWith(".")) {
    return false;
  }
  return true;
}

/**
 * Infer project(s) from directory name when DSN detection fails.
 * Uses word-boundary matching (`\b`) against all accessible projects.
 *
 * Caches results in dsn_cache with source: "inferred" for performance.
 * Cache is invalidated when directory mtime changes or after 24h TTL.
 *
 * @param cwd - Current working directory
 * @returns Resolved targets, or empty if no matches found
 */
async function inferFromDirectoryName(cwd: string): Promise<ResolvedTargets> {
  const { projectRoot } = await findProjectRoot(cwd);
  const dirName = basename(projectRoot);

  // Skip inference for invalid directory names
  if (!isValidDirNameForInference(dirName)) {
    return { targets: [] };
  }

  // Check cache first (reuse DSN cache with source: "inferred")
  const cached = getCachedDsn(projectRoot);
  if (cached?.source === "inferred") {
    const detectedFrom = `directory name "${dirName}"`;

    // Return all cached targets if available
    if (cached.allResolved && cached.allResolved.length > 0) {
      const targets = cached.allResolved.map((r) => ({
        org: r.orgSlug,
        project: r.projectSlug,
        orgDisplay: r.orgName,
        projectDisplay: r.projectName,
        detectedFrom,
      }));
      return {
        targets,
        footer:
          targets.length > 1
            ? `Found ${targets.length} projects matching directory "${dirName}"`
            : undefined,
      };
    }

    // Fallback to single resolved target (legacy cache entries)
    if (cached.resolved) {
      return {
        targets: [
          {
            org: cached.resolved.orgSlug,
            project: cached.resolved.projectSlug,
            orgDisplay: cached.resolved.orgName,
            projectDisplay: cached.resolved.projectName,
            detectedFrom,
          },
        ],
      };
    }
  }

  // Search for matching projects using word-boundary matching
  let matches: Awaited<ReturnType<typeof findProjectsByPattern>>;
  // oxlint-disable-next-line sentry-cli/no-silent-catch -- grandfathered silent catch — see #1531; drain by adding log.debug()/log.warn() or re-throwing.
  try {
    matches = await findProjectsByPattern(dirName);
  } catch {
    // If not authenticated or API fails, skip inference silently
    return { targets: [] };
  }

  if (matches.length === 0) {
    return { targets: [] };
  }

  // Cache all matches for faster subsequent lookups
  const [primary] = matches;
  if (primary) {
    const toResolvedInfo = (m: (typeof matches)[number]) => ({
      orgSlug: m.orgSlug,
      orgName: m.organization?.name ?? m.orgSlug,
      projectSlug: m.slug,
      projectName: m.name,
    });
    const allResolved = matches.map(toResolvedInfo);

    setCachedDsn(projectRoot, {
      dsn: "", // No DSN for inferred
      projectId: primary.id,
      source: "inferred",
      resolved: toResolvedInfo(primary), // Primary for backwards compatibility
      allResolved,
    });
  }

  const detectedFrom = `directory name "${dirName}"`;
  const targets: ResolvedTarget[] = matches.map((m) => ({
    org: m.orgSlug,
    project: m.slug,
    projectId: toNumericId(m.id),
    orgDisplay: m.organization?.name ?? m.orgSlug,
    projectDisplay: m.name,
    detectedFrom,
  }));

  return {
    targets,
    footer:
      matches.length > 1
        ? `Found ${matches.length} projects matching directory "${dirName}"`
        : undefined,
  };
}

/**
 * Search every accessible organization for the projects linked to a
 * repository, strongest link first, and cache the result.
 *
 * Like directory name inference, it finds nothing when the user is not
 * logged in or the API fails, so detection falls through to the next step.
 * A result is cached only when every organization answered, so a failed
 * search is not remembered as "no linked project".
 *
 * @param repoName - Repository path from the git remote (`owner/repo`)
 * @returns The linked projects with their organizations
 */
async function fetchRepositoryProjects(
  repoName: string,
): Promise<CachedRepoProject[]> {
  let orgs: SentryOrganization[];
  try {
    orgs = await listOrganizations();
  } catch (error) {
    log.debug("Could not list organizations for repository lookup", error);
    return [];
  }

  // `null` marks an organization whose search failed.
  const perOrg = await mapBounded(
    orgs,
    async (org) => {
      try {
        const projects = await findRepositoryProjects(org.slug, repoName);
        const orgName = resolveOrgDisplayName(org.slug, org.name);
        return projects.map((p) => ({ ...p, orgSlug: org.slug, orgName }));
      } catch (error) {
        log.debug(`Could not look up "${repoName}" in '${org.slug}'`, error);
        return null;
      }
    },
    ORG_FANOUT_CONCURRENCY,
  );

  const linked = sortByLinkStrength(perOrg.flatMap((p) => p ?? []));
  const complete = perOrg.every((p) => p !== null);
  if (complete) {
    try {
      setCachedRepoProjects(repoName, linked);
    } catch (error) {
      log.debug(`Could not cache the projects linked to "${repoName}"`, error);
    }
  }
  return linked;
}

/**
 * Find the projects that Sentry links to the checkout's repository.
 *
 * Reads the repository from the `upstream` or `origin` remote, finds it in
 * every accessible organization, and returns the projects linked to it,
 * strongest link first across organizations. In a monorepo, only the
 * projects whose code mappings cover the current directory are returned.
 * The lookup is cached per repository for a day. Sentry makes these links during SCM-first project
 * creation, when it derives code mappings, and in project settings.
 *
 * @param cwd - Current working directory
 * @returns Resolved targets, or empty when there is no remote or no link
 */
async function inferFromRepository(cwd: string): Promise<ResolvedTargets> {
  const { projectRoot } = await findProjectRoot(cwd);
  const repo = inferRepositoryName(projectRoot);
  if (!repo) {
    return { targets: [] };
  }

  const linked =
    getCachedRepoProjects(repo.name) ??
    (await fetchRepositoryProjects(repo.name));

  // In a monorepo, keep the projects whose code mappings cover this directory.
  const prefix = getWorkTreePrefix(cwd);
  const owners =
    prefix === undefined ? linked : pickProjectsForPath(linked, prefix);

  const detectedFrom = `repository "${repo.name}"`;
  const targets: ResolvedTarget[] = owners.map((p) => ({
    org: p.orgSlug,
    project: p.slug,
    projectId: toNumericId(p.id),
    orgDisplay: p.orgName,
    projectDisplay: p.slug,
    detectedFrom,
  }));

  return {
    targets,
    footer:
      targets.length > 1
        ? `Found ${targets.length} projects linked to repository "${repo.name}"`
        : undefined,
  };
}

/**
 * Read org/project from SENTRY_ORG and SENTRY_PROJECT environment variables.
 *
 * SENTRY_PROJECT supports the `<org>/<project>` combo notation (presence of
 * `/` distinguishes it from a plain project slug). When the combo form is
 * used, SENTRY_ORG is ignored.
 *
 * When no org is set, the org embedded in an org auth token (`sntrys_`) is
 * used, matching legacy sentry-cli. Such a token only works for that org, so
 * it is the only org that can succeed. This is what lets bundler-plugin and CI
 * setups pass just a token and a project (CLI-3B).
 *
 * @returns Resolved org+project, org-only, or null if no org source is set
 */
export function resolveFromEnvVars(): {
  org: string;
  project?: string;
  detectedFrom: string;
} | null {
  const rawProject = getEnv()["SENTRY_PROJECT"]?.trim();
  refuseLocal([getEnv()["SENTRY_ORG"]?.trim(), rawProject]);

  // SENTRY_PROJECT=org/project combo takes priority.
  // If the value contains a slash it is always treated as combo notation;
  // a malformed combo (empty org or project part) is discarded entirely
  // so it cannot leak a slash into a project slug.
  if (rawProject?.includes("/")) {
    const slashIdx = rawProject.indexOf("/");
    const org = rawProject.slice(0, slashIdx);
    const project = rawProject.slice(slashIdx + 1);
    if (org && project) {
      return { org, project, detectedFrom: "SENTRY_PROJECT env var" };
    }
    // Malformed combo — fall through without using rawProject as a slug
    const envOrg = getEnv()["SENTRY_ORG"]?.trim();
    return envOrg ? { org: envOrg, detectedFrom: "SENTRY_ORG env var" } : null;
  }

  const envOrg = getEnv()["SENTRY_ORG"]?.trim();

  if (envOrg && rawProject) {
    return {
      org: envOrg,
      project: rawProject,
      detectedFrom: "SENTRY_ORG / SENTRY_PROJECT env vars",
    };
  }

  if (envOrg) {
    return { org: envOrg, detectedFrom: "SENTRY_ORG env var" };
  }

  const tokenOrg = parseSntrysClaim(getAuthToken())?.org;
  if (tokenOrg) {
    return rawProject
      ? {
          org: tokenOrg,
          project: rawProject,
          detectedFrom: "org auth token / SENTRY_PROJECT env var",
        }
      : { org: tokenOrg, detectedFrom: "org auth token" };
  }

  return null;
}

/**
 * Find project slugs in the org that are similar to the given slug.
 *
 * Delegates to the shared {@link fuzzyMatch} utility which provides
 * exact, prefix, substring, and Levenshtein distance matching — so
 * typos like "senry" → "sentry" are caught in addition to simple
 * prefix/substring matches. Falls back gracefully on API errors
 * since this is a best-effort hint, not a critical path.
 *
 * @param org - Organization slug to search in
 * @param slug - The project slug that wasn't found
 * @returns Up to 3 similar project slugs, or empty array on error
 */
async function findSimilarProjects(
  org: string,
  slug: string,
): Promise<string[]> {
  // oxlint-disable-next-line sentry-cli/no-silent-catch -- grandfathered silent catch — see #1531; drain by adding log.debug()/log.warn() or re-throwing.
  try {
    const projects = await listProjects(org);
    const slugs = projects.map((p) => p.slug);
    return fuzzyMatch(slug, slugs, { maxResults: 3 });
  } catch {
    // Best-effort — don't let listing failures block the error message
    return [];
  }
}

/**
 * Find similar project slugs across all accessible organizations.
 *
 * Used by project-search resolution when an exact slug match fails.
 * Lists projects in each org, then fuzzy-matches the slug against all
 * available project slugs. Best-effort: API or auth failures for individual
 * orgs are silently skipped.
 *
 * @param slug - The project slug that wasn't found
 * @param orgs - Accessible organizations to search
 * @returns Up to 5 similar projects with their org context, or empty array
 */
async function findSimilarProjectsAcrossOrgs(
  slug: string,
  orgs: { slug: string }[],
  /** Optional display name (e.g. user typed "My Project"). When provided,
   *  the search also fuzzy-matches against project display names, making
   *  it possible to resolve display-name input to the correct slug even
   *  when the slug convention differs (e.g. underscores vs dashes). */
  displayName?: string,
): Promise<ProjectWithOrg[]> {
  // oxlint-disable-next-line sentry-cli/no-silent-catch -- grandfathered silent catch — see #1531; drain by adding log.debug()/log.warn() or re-throwing.
  try {
    const concurrency = pLimit(5);
    const orgProjects = await Promise.all(
      orgs.map((org) =>
        concurrency(async () => {
          const result = await withAuthGuard(() => listProjects(org.slug));
          if (!result.ok) {
            return [];
          }
          return result.value.map((project) => ({
            ...project,
            orgSlug: org.slug,
          }));
        }),
      ),
    );
    const allProjects = orgProjects.flat();

    // Deduplicate slugs so fuzzyMatch doesn't waste slots on the same
    // project appearing in multiple orgs.
    const uniqueSlugs = [...new Set(allProjects.map((p) => p.slug))];
    const slugMatches = fuzzyMatch(slug, uniqueSlugs, { maxResults: 5 });

    // When a display name is provided (input contained spaces), also
    // fuzzy-match against project names. A name hit is mapped back to
    // the corresponding slug so callers get a uniform result shape.
    let nameMatchedSlugs: string[] = [];
    if (displayName) {
      const nameToSlug = new Map<string, string>();
      for (const p of allProjects) {
        // First slug wins — if multiple projects share a name, the first
        // encountered org's project is used. Ambiguity is resolved later
        // by the caller when results.length > 1.
        if (!nameToSlug.has(p.name)) {
          nameToSlug.set(p.name, p.slug);
        }
      }
      const uniqueNames = [...nameToSlug.keys()];
      const matchedNames = fuzzyMatch(displayName, uniqueNames, {
        maxResults: 5,
      });
      nameMatchedSlugs = matchedNames
        .map((n) => nameToSlug.get(n))
        .filter((s): s is string => s !== undefined);
    }

    // Merge slug matches and name matches, preferring slug matches.
    const mergedSlugs = [...new Set([...slugMatches, ...nameMatchedSlugs])];

    // Expand matched slugs back to org-qualified entries (may include
    // the same slug from multiple orgs — that's correct for suggestions).
    return mergedSlugs.flatMap((matched) =>
      allProjects.filter((p) => p.slug === matched),
    );
  } catch {
    return [];
  }
}

/** Result of a fuzzy project recovery attempt. */
type FuzzyRecoveryResult =
  | {
      kind: "match";
      org: string;
      project: string;
      projectData: ProjectWithOrg;
    }
  | { kind: "suggestions"; suggestions: string[] }
  | { kind: "none" };

/**
 * Attempt fuzzy matching when a project slug isn't found.
 *
 * Returns a discriminated result so callers can decide how to handle each
 * case (log, throw, or return empty for JSON mode). Does NOT log or throw
 * — callers own the side effects.
 *
 * - `match` — exactly one similar project found (unambiguous intent)
 * - `suggestions` — multiple matches, caller should show them
 * - `none` — no similar projects found
 */
export async function tryFuzzyProjectRecovery(
  slug: string,
  orgs: { slug: string }[],
  /** Optional display name for name-based matching (see {@link findSimilarProjectsAcrossOrgs}). */
  displayName?: string,
): Promise<FuzzyRecoveryResult> {
  const similar = await findSimilarProjectsAcrossOrgs(slug, orgs, displayName);
  if (similar.length === 1) {
    const match = similar[0] as (typeof similar)[0];
    return {
      kind: "match",
      org: match.orgSlug,
      project: match.slug,
      projectData: match,
    };
  }
  if (similar.length > 1) {
    return {
      kind: "suggestions",
      suggestions: [
        `Similar projects: ${similar.map((s) => `'${s.orgSlug}/${s.slug}'`).join(", ")}`,
      ],
    };
  }
  return { kind: "none" };
}

// ---------------------------------------------------------------------------
// Project-search classification — shared across all resolution sites
// ---------------------------------------------------------------------------

type ParsedProjectSearch = Extract<
  ParsedOrgProject,
  { type: "project-search" }
>;

type ProjectSearchContext = {
  displaySlug: string;
  scopedOrg: string | undefined;
};

/** Canonical classification of a project-search target. */
export type ProjectSearchTargetResolution = ProjectSearchContext &
  (
    | {
        kind: "projects";
        projects: [ProjectWithOrg, ...ProjectWithOrg[]];
      }
    | { kind: "organization"; org: string }
    | {
        kind: "fuzzy-project";
        org: string;
        project: string;
        projectData: ProjectWithOrg;
      }
    | { kind: "not-found"; suggestions: string[] }
  );

/** Options for {@link classifyProjectSearchTarget}. */
type ClassifyProjectSearchTargetOptions = {
  /** Disable fuzzy recovery for callers with special miss semantics. */
  fuzzy?: boolean;
};

/**
 * Classify a project-search target with one shared precedence:
 * exact project(s), exact organization, fuzzy project, then not found.
 *
 * Scoped display-name targets keep their organization scope. Explicit
 * `<org>/` and `<org>/<project>` inputs are parsed into other variants and
 * never enter this classifier.
 *
 * @param parsed - A parsed project-search target
 * @param options - Optional fuzzy-recovery policy
 * @returns A capability-neutral classification for the caller to interpret
 */
export async function classifyProjectSearchTarget(
  parsed: ParsedProjectSearch,
  options: ClassifyProjectSearchTargetOptions = {},
): Promise<ProjectSearchTargetResolution> {
  const displaySlug = parsed.originalSlug ?? parsed.projectSlug;
  const scopedOrg = parsed.org
    ? await resolveEffectiveOrg(parsed.org)
    : undefined;
  const isDisplayName = parsed.originalSlug !== undefined;
  const searchResult = isDisplayName
    ? { projects: [], orgs: await listOrganizations() }
    : await findProjectsBySlug(parsed.projectSlug);
  const orgs =
    scopedOrg === undefined
      ? searchResult.orgs
      : searchResult.orgs.filter((org) => org.slug === scopedOrg);
  const projects =
    scopedOrg === undefined
      ? searchResult.projects
      : searchResult.projects.filter(
          (project) => project.orgSlug === scopedOrg,
        );
  const context: ProjectSearchContext = { displaySlug, scopedOrg };

  const [firstProject, ...remainingProjects] = projects;
  if (firstProject) {
    return {
      ...context,
      kind: "projects",
      projects: [firstProject, ...remainingProjects],
    };
  }

  const matchingOrg = orgs.find((org) => org.slug === parsed.projectSlug);
  if (matchingOrg) {
    return { ...context, kind: "organization", org: matchingOrg.slug };
  }

  if (options.fuzzy !== false) {
    const fuzzy = await tryFuzzyProjectRecovery(
      parsed.projectSlug,
      orgs,
      parsed.originalSlug,
    );
    if (fuzzy.kind === "match") {
      log.warn(
        `No project matching '${displaySlug}'. Using '${fuzzy.project}' in org '${fuzzy.org}'.`,
      );
      return {
        ...context,
        kind: "fuzzy-project",
        org: fuzzy.org,
        project: fuzzy.project,
        projectData: fuzzy.projectData,
      };
    }
    if (fuzzy.kind === "suggestions") {
      return {
        ...context,
        kind: "not-found",
        suggestions: fuzzy.suggestions,
      };
    }
  }

  return { ...context, kind: "not-found", suggestions: [] };
}

/** Return actionable suggestions for a classified project-search miss. */
export function projectSearchNotFoundSuggestions(
  resolution: Extract<ProjectSearchTargetResolution, { kind: "not-found" }>,
): string[] {
  if (resolution.suggestions.length > 0) {
    return resolution.suggestions;
  }
  if (resolution.scopedOrg) {
    return [
      `No project with this name found in organization '${resolution.scopedOrg}'`,
      `Check the organization slug or try: ${sentry`project list ${resolution.scopedOrg}/`}`,
    ];
  }
  return ["No project with this slug found in any accessible organization"];
}

/**
 * Build {@link ResolutionError} suggestions when `getProject(org, project)` 404s.
 *
 * @param org - Organization slug from the user's target
 * @param project - Project segment that failed lookup (slug or numeric ID)
 * @param similar - Fuzzy-matched project slugs in the org, if any
 */
function buildProjectNotFoundSuggestions(
  org: string,
  project: string,
  similar: string[],
): string[] {
  const suggestions: string[] = [];
  if (isAllDigits(project)) {
    suggestions.push(
      "Project targets use slugs (e.g. 'frontend'), not numeric project IDs",
    );
  }
  if (similar.length > 0) {
    suggestions.push(
      `Similar projects: ${similar.map((s) => `'${s}'`).join(", ")}`,
    );
  }
  suggestions.push(
    `Check the project slug at https://sentry.io/organizations/${org}/projects/`,
  );
  return suggestions;
}

/**
 * Fetch the numeric project ID for an explicit org/project pair.
 *
 * Throws on auth errors, 404s, and a project outside the session's scope
 * (user-actionable). Returns undefined for transient failures (network,
 * 500s) so the command can still attempt slug-based querying as a
 * fallback. Callers that cannot fall back to slug scoping pass `strict` to
 * get the underlying error instead.
 *
 * On 404, attempts to list similar projects in the org to help the
 * user find the correct slug (CLI-C0, 36 users).
 *
 * Consults the slug-based project cache first to avoid an extra
 * `GET /projects/{org}/{project}/` call on every `<org>/<project>`
 * invocation. The cache is populated by `listProjects()` (batch) and
 * by DSN resolution. Cache entries without a `projectId` fall through
 * to the API call (older rows from before schema v7). A target-scoped
 * invocation skips the cache, so the transport sees the lookup and
 * refuses a project outside the scope (see `target-scope.ts`).
 *
 * @param options.strict - Re-throw non-404 lookup failures instead of
 *   returning `undefined`
 */
export async function fetchProjectId(
  org: string,
  project: string,
  options: { strict?: boolean } = {},
): Promise<number | undefined> {
  // Cache-first: avoid a round trip when `listProjects()` or DSN resolution
  // has already populated the entry for this (org, project) slug pair.
  // Addresses the `sentry.issue.list` "Consecutive HTTP" performance issue
  // where the preflight project lookup ran before every issues fetch.
  const cached = getTargetScope()
    ? undefined
    : getCachedProjectBySlug(org, project);
  if (cached?.projectId) {
    const numeric = toNumericId(cached.projectId);
    if (numeric !== undefined) {
      return numeric;
    }
  }

  const projectResult = await withAuthGuard(() => getProject(org, project));
  if (!projectResult.ok) {
    if (
      projectResult.error instanceof ApiError &&
      projectResult.error.status === 404
    ) {
      const missing = serverOf(org).missing?.(org, {
        kind: "project",
        project,
      });
      if (missing) {
        throw missing;
      }
      const similar = await findSimilarProjects(org, project);
      throw new ResolutionError(
        `Project '${project}'`,
        `not found in organization '${org}'`,
        sentry`project list ${org}/`,
        buildProjectNotFoundSuggestions(org, project, similar),
      );
    }
    // The transport refuses a project outside the session's scope with a
    // ResolutionError. Falling back to slug scoping would list nothing.
    if (options.strict || projectResult.error instanceof ResolutionError) {
      throw projectResult.error;
    }
    return;
  }

  const project_ = projectResult.value;
  cacheResolvedProject(project_, org, project);

  return toNumericId(project_.id);
}

/** Cache successful project discovery without failing on an unavailable DB. */
function cacheResolvedProject(
  project: SentryProject,
  orgIdentifier: string,
  projectIdentifier: string,
): void {
  if (project.organization) {
    try {
      setCachedProject(project.organization.id, project.id, {
        orgSlug: project.organization.slug,
        orgName: resolveOrgDisplayName(
          project.organization.slug,
          project.organization.name,
        ),
        projectSlug: project.slug,
        projectName: project.name,
        projectId: project.id,
      });
    } catch (cacheErr) {
      log.debug(
        `Failed to cache project '${orgIdentifier}/${projectIdentifier}': ${String(cacheErr)}`,
      );
    }
  }
}

/**
 * Look up the projects of a comma-separated selector (`org/web,api`).
 *
 * Each slug is fetched directly and in parallel, so the cost follows the
 * number of slugs rather than the size of the organization. The caller
 * decides how to treat `missing`.
 *
 * @param org - Organization slug
 * @param slugs - Project slugs to find
 * @returns `found` in input order plus the slugs that returned 404
 * @throws The underlying error for any lookup failure other than a 404
 */
export async function findProjectsInOrg(
  org: string,
  slugs: readonly string[],
): Promise<{ found: SentryProject[]; missing: string[] }> {
  const limit = pLimit(ORG_FANOUT_CONCURRENCY);
  const lookups = await Promise.all(
    slugs.map((slug) =>
      limit(async () => {
        const result = await withAuthGuard(() => getProject(org, slug));
        if (result.ok) {
          return { slug, project: result.value };
        }
        if (result.error instanceof ApiError && result.error.status === 404) {
          return { slug, project: undefined };
        }
        throw result.error;
      }),
    ),
  );
  return {
    found: lookups.flatMap(({ project }) => (project ? [project] : [])),
    missing: lookups.flatMap(({ slug, project }) => (project ? [] : [slug])),
  };
}

/**
 * Merge the not-found errors of several selector slugs into one.
 *
 * Suggestions every slug shares (such as the org's projects page) are listed
 * once; the rest are prefixed with the slug they belong to, so similar-project
 * hints stay attributable.
 *
 * @param org - Organization slug the selector was resolved in
 * @param misses - Unknown slugs with the error their lookup raised
 * @returns A single error naming every unknown slug
 */
function combineProjectNotFoundErrors(
  org: string,
  misses: readonly { slug: string; error: ResolutionError }[],
): ResolutionError {
  const [first, ...others] = misses.map(
    ({ error }) => new Set(error.suggestions),
  );
  const shared = [...(first ?? [])].filter((suggestion) =>
    others.every((suggestions) => suggestions.has(suggestion)),
  );
  const specific = misses.flatMap(({ slug, error }) =>
    error.suggestions
      .filter((suggestion) => !shared.includes(suggestion))
      .map((suggestion) => `'${slug}': ${suggestion}`),
  );
  return new ResolutionError(
    `Projects ${misses.map(({ slug }) => `'${slug}'`).join(", ")}`,
    `not found in organization '${org}'`,
    sentry`project list ${org}/`,
    [...specific, ...shared],
  );
}

/**
 * Resolve the project slugs of a comma-separated selector to numeric IDs.
 *
 * Each slug takes the same cache-first path as a single `<org>/<project>`
 * target ({@link fetchProjectId}), in parallel: a warm cache costs no
 * requests and a cold one a single `getProject` per slug. Unknown slugs are
 * reported here because the issues endpoint answers them with a 403 that
 * reads like a permissions problem. Lookups are strict: a slug is never sent
 * in place of an ID, since self-hosted releases before 26.6 reject
 * non-numeric `project` values.
 *
 * @param org - Organization slug
 * @param slugs - Project slugs to resolve
 * @returns Numeric project IDs in input order
 * @throws {ResolutionError} When any slug does not exist in `org`; a single
 *   miss keeps the error of the single-project path, several misses are
 *   merged with each slug's suggestions
 * @throws The underlying error when a lookup fails for any other reason
 */
export async function resolveProjectIdsInOrg(
  org: string,
  slugs: readonly string[],
): Promise<number[]> {
  const limit = pLimit(ORG_FANOUT_CONCURRENCY);
  const lookups = await Promise.all(
    slugs.map((slug) =>
      limit(() =>
        fetchProjectId(org, slug, { strict: true }).then(
          (id) => ({ slug, id, error: undefined }),
          (error: unknown) => ({ slug, id: undefined, error }),
        ),
      ),
    ),
  );

  const failure = lookups.find(
    ({ error }) => error !== undefined && !(error instanceof ResolutionError),
  );
  if (failure) {
    throw failure.error;
  }
  const misses = lookups.flatMap(({ slug, error }) =>
    error instanceof ResolutionError ? [{ slug, error }] : [],
  );
  const [onlyMiss] = misses;
  if (onlyMiss && misses.length === 1) {
    throw onlyMiss.error;
  }
  if (misses.length > 1) {
    throw combineProjectNotFoundErrors(org, misses);
  }
  return lookups.map(({ slug, id }) => {
    if (id === undefined) {
      throw new ResolutionError(
        `Project '${slug}'`,
        `has no numeric ID in organization '${org}'`,
        sentry`project list ${org}/`,
      );
    }
    return id;
  });
}

/** How an issue search selects projects: by numeric ID, or in its query. */
type ProjectScope = { projectIds?: number[]; projectQuery?: string };

/**
 * Projects of an organization for an issue search: their numeric IDs
 * ({@link resolveProjectIdsInOrg}), or a `project:` filter on a server that
 * has none, such as Sentry Local, whose projects are sessions.
 */
export async function resolveProjectScope(
  org: string,
  slugs: readonly string[],
): Promise<ProjectScope> {
  if (!serverOf(org).numericProjectIds) {
    return { projectQuery: `project:[${slugs.join(",")}]` };
  }
  return { projectIds: await resolveProjectIdsInOrg(org, slugs) };
}

/**
 * Resolve a project slug to its numeric ID for Events API queries, tolerating failures.
 *
 * Log/trace/span listing scopes by the `project` query param instead of the
 * `project:<slug>` search filter, which only matches projects that are actively
 * selected in the org (see #1317). This helper resolves the slug so callers can
 * pass a numeric ID.
 *
 * Behaviour:
 * - Empty slug, from `@local/` → `undefined`: there is no project to scope by.
 * - Numeric slug → returned as-is (already an ID).
 * - Slug that resolves → its numeric ID.
 * - Transient resolution failure → `undefined`, so the caller falls back to
 *   slug-based query scoping rather than failing the command.
 *
 * User-actionable errors from {@link fetchProjectId} — {@link AuthError},
 * {@link HostScopeError}, a 404 {@link ResolutionError}, and any other
 * {@link CliError} — are re-thrown so the command fails with a clear message
 * instead of silently degrading to slug scoping. Only genuinely unexpected
 * (non-{@link CliError}) failures are swallowed as transient.
 */
export async function resolveLogProjectId(
  org: string,
  project: string,
): Promise<number | undefined> {
  if (!project) {
    return;
  }
  if (isAllDigits(project)) {
    return Number(project);
  }
  try {
    return await fetchProjectId(org, project);
  } catch (error) {
    if (error instanceof CliError) {
      throw error;
    }
    log.debug(
      `Failed to resolve project ID for '${org}/${project}'; falling back to slug scoping`,
      error,
    );
    return;
  }
}

/**
 * Maximum concurrent DSN resolution API calls.
 * Prevents overwhelming the Sentry API with parallel requests when
 * many DSNs are detected (e.g., monorepos or repos with test fixtures).
 */
const DSN_RESOLVE_CONCURRENCY = 5;

/**
 * Maximum time (ms) to spend resolving DSNs before returning partial results.
 * Prevents indefinite hangs when the API is slow or rate-limiting.
 */
const DSN_RESOLVE_TIMEOUT_MS = 15_000;

/**
 * Resolve DSNs with a concurrency limit and overall timeout.
 *
 * Uses p-limit's `map` helper for concurrency control and races it
 * against `AbortSignal.timeout` so the CLI never hangs indefinitely.
 * Queued tasks check the abort signal before doing work (same pattern
 * as code-scanner's earlyExit flag from PR #414). In-flight tasks that
 * already started are abandoned on timeout — their individual HTTP
 * timeouts (30s in sentry-client.ts) bound them independently.
 *
 * Results are written to a shared array so that tasks completing before
 * the deadline are captured even when the overall operation times out.
 *
 * @param dsns - Deduplicated DSNs to resolve
 * @returns Array of resolved targets (null for failures/timeouts)
 */
async function resolveDsnsWithTimeout(
  dsns: DetectedDsn[],
): Promise<(ResolvedTarget | null)[]> {
  const limit = pLimit(DSN_RESOLVE_CONCURRENCY);
  const signal = AbortSignal.timeout(DSN_RESOLVE_TIMEOUT_MS);

  // Shared results array — tasks write their result as they complete,
  // so partial results survive timeout.
  // oxlint-disable-next-line unicorn/no-new-array -- This explicitly allocates a fixed-length array.
  const results: (ResolvedTarget | null)[] = new Array(dsns.length).fill(null);

  const mapDone = limit.map(dsns, (dsn, i) => {
    if (signal.aborted) {
      return Promise.resolve(null);
    }
    return resolveDsnToTarget(dsn).then((target) => {
      results[i] = target;
      return target;
    });
  });

  // Race limit.map against the abort signal so in-flight tasks
  // don't block the timeout.
  const aborted = new Promise<"timeout">((resolve) => {
    signal.addEventListener("abort", () => resolve("timeout"), { once: true });
  });
  const raceResult = await Promise.race([
    mapDone.then(() => "done" as const),
    aborted,
  ]);

  if (raceResult === "timeout") {
    log.warn(
      `DSN resolution timed out after ${DSN_RESOLVE_TIMEOUT_MS / 1000}s, returning partial results`,
    );
  }

  return results;
}

/**
 * Resolve all targets for monorepo-aware commands.
 *
 * When multiple DSNs are detected, resolves all of them in parallel
 * (with concurrency limiting) and returns a footer message for display.
 *
 * Resolution priority:
 * 1. Explicit org and project - returns single target
 * 2. SENTRY_ORG / SENTRY_PROJECT env vars - returns single target
 * 3. `.sentryclirc` config file - returns single target
 * 4. DSN auto-detection - may return multiple targets
 * 5. Config defaults - returns single target
 * 6. Linked repository - projects Sentry links to the git remote's repository
 * 7. Directory name inference - matches project slugs with word boundaries
 *
 * @param options - Resolution options with org, project, and cwd
 * @returns All resolved targets and optional footer message
 * @throws Error if only one of org/project is provided
 */
export async function resolveAllTargets(
  options: ResolveOptions,
): Promise<ResolvedTargets> {
  return await withTracingSpan(
    "resolveAllTargets",
    "resolve",
    // Priority-based resolution cascade requires sequential checks.
    async (span) => {
      const { org, project, cwd } = options;

      // 1. CLI flags take priority (both must be provided together)
      if (org && project) {
        span.setAttribute("resolve.method", "flags");
        setOrgProjectContext([org], [project]);
        return {
          targets: [
            {
              org,
              project,
              orgDisplay: org,
              projectDisplay: project,
            },
          ],
        };
      }

      // Error if only one flag is provided — not an auto-detect failure
      if (org || project) {
        throw new ContextError(
          "Organization and project",
          options.usageHint ?? sentry`<command> <org>/<project>`,
          [],
        );
      }

      log.debug("No explicit org/project flags provided, trying env vars");

      // 2. SENTRY_ORG / SENTRY_PROJECT environment variables
      const envVars = resolveFromEnvVars();
      if (envVars?.project) {
        span.setAttribute("resolve.method", "env_vars");
        setOrgProjectContext([envVars.org], [envVars.project]);
        return {
          targets: [
            {
              org: envVars.org,
              project: envVars.project,
              orgDisplay: envVars.org,
              projectDisplay: envVars.project,
              detectedFrom: envVars.detectedFrom,
            },
          ],
        };
      }

      log.debug(
        `No SENTRY_ORG/SENTRY_PROJECT env vars, trying ${CONFIG_FILENAME} config file`,
      );

      // 3. .sentryclirc config file (walked up from cwd, merged with global)
      const rcConfig = await loadSentryCliRc(cwd);
      if (rcConfig.org && rcConfig.project) {
        span.setAttribute("resolve.method", "sentryclirc");
        setOrgProjectContext([rcConfig.org], [rcConfig.project]);
        return {
          targets: [
            {
              org: rcConfig.org,
              project: rcConfig.project,
              orgDisplay: rcConfig.org,
              projectDisplay: rcConfig.project,
              detectedFrom: `${CONFIG_FILENAME} (${rcConfig.sources.project})`,
            },
          ],
        };
      }

      log.debug(`No ${CONFIG_FILENAME} org/project, trying DSN auto-detection`);

      // 4. DSN auto-detection (may find multiple in monorepos). DSNs in the
      //    current project beat the global saved defaults, which were saved
      //    in some other directory.
      const detection = await detectAllDsns(cwd);
      const resolved =
        detection.all.length > 0 ? await resolveDetectedDsns(detection) : null;
      if (resolved && resolved.targets.length > 0) {
        span.setAttribute("resolve.method", "dsn");
        const [target, ...others] = resolved.targets;
        if (target && others.length === 0) {
          // Not awaited: linking runs alongside the command and never rejects.
          void saveRepositoryLink(cwd, target);
        }
        return resolved;
      }

      // 5. Config defaults
      const defaultTarget = savedDefaultTarget();
      if (defaultTarget) {
        span.setAttribute("resolve.method", "defaults");
        setOrgProjectContext([defaultTarget.org], [defaultTarget.project]);
        return { targets: [defaultTarget] };
      }

      // DSNs were found but none resolved: report them rather than guess.
      if (resolved) {
        span.setAttribute("resolve.method", "dsn");
        return resolved;
      }

      log.debug("No DSNs or config defaults, trying the linked repository");
      // 6. Projects linked to the git remote's repository
      const linked = await inferFromRepository(cwd);
      if (linked.targets.length > 0) {
        span.setAttribute("resolve.method", "repository");
        setOrgProjectContext(
          [...new Set(linked.targets.map((t) => t.org))],
          [...new Set(linked.targets.map((t) => t.project))],
        );
        return linked;
      }
      // 7. Fallback: infer from directory name
      const result = await inferFromDirectoryName(cwd);
      if (result.targets.length === 0) {
        span.setAttribute("resolve.method", "none");
        log.debug(
          "Directory name inference found no matching projects — auto-detection failed",
        );
      } else {
        span.setAttribute("resolve.method", "inference");
        const uniqueOrgs = [...new Set(result.targets.map((t) => t.org))];
        const uniqueProjects = [
          ...new Set(result.targets.map((t) => t.project)),
        ];
        setOrgProjectContext(uniqueOrgs, uniqueProjects);
      }
      return result;
    },
    { "resolve.mode": "multi" },
  );
}

/**
 * Deduplicate detected DSNs and resolve them with concurrency limiting.
 *
 * Groups DSNs by (orgId, projectId) or publicKey, resolves one per unique
 * combination, then deduplicates resolved targets by org+project slug.
 *
 * @param detection - DSN detection result with all found DSNs
 * @returns Resolved targets with optional footer message
 */
async function resolveDetectedDsns(
  detection: DsnDetectionResult,
): Promise<ResolvedTargets> {
  // Deduplicate DSNs by (orgId, projectId) or publicKey before resolution.
  // Multiple DSNs in test fixtures or monorepos can share the same org+project
  // — resolving each unique pair once avoids redundant API calls.
  const uniqueDsnMap = new Map<string, DetectedDsn>();
  for (const dsn of detection.all) {
    const dedupeKey = dsn.orgId
      ? `${dsn.orgId}:${dsn.projectId}`
      : `key:${dsn.publicKey}`;
    if (!uniqueDsnMap.has(dedupeKey)) {
      uniqueDsnMap.set(dedupeKey, dsn);
    }
  }
  const uniqueDsns = [...uniqueDsnMap.values()];

  log.debug(
    `Resolving ${uniqueDsns.length} unique DSN targets (${detection.all.length} total detected)`,
  );

  // Resolve with concurrency limit to avoid overwhelming the Sentry API.
  // Without this, large repos can fire 100+ concurrent HTTP requests,
  // triggering rate limiting (429) and retry storms.
  const resolvedTargets = await resolveDsnsWithTimeout(uniqueDsns);

  // Filter out failed resolutions and deduplicate by org+project
  // (different orgId forms can resolve to the same org slug)
  const seen = new Set<string>();
  const targets = resolvedTargets.filter((t): t is ResolvedTarget => {
    if (t === null) {
      return false;
    }
    const key = `${t.org}:${t.project}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });

  // Count DSNs that couldn't be resolved (API errors, permissions, etc.)
  const unresolvedCount = resolvedTargets.filter((t) => t === null).length;

  if (targets.length === 0) {
    return {
      targets: [],
      skippedSelfHosted: unresolvedCount > 0 ? unresolvedCount : undefined,
      detectedDsns: detection.all,
    };
  }

  // Format footer if multiple projects detected
  const footer =
    targets.length > 1 ? formatMultipleProjectsFooter(targets) : undefined;

  // Set telemetry context for all resolved targets
  const uniqueOrgs = [...new Set(targets.map((t) => t.org))];
  const uniqueProjects = [...new Set(targets.map((t) => t.project))];
  setOrgProjectContext(uniqueOrgs, uniqueProjects);

  return {
    targets,
    footer,
    skippedSelfHosted: unresolvedCount > 0 ? unresolvedCount : undefined,
    detectedDsns: detection.all,
  };
}

/**
 * Resolve organization and project from multiple sources.
 *
 * Resolution priority:
 * 1. Explicit org and project - both must be provided together
 * 2. SENTRY_ORG / SENTRY_PROJECT env vars
 * 3. `.sentryclirc` config file
 * 4. DSN auto-detection
 * 5. Config defaults
 * 6. Linked repository - projects Sentry links to the git remote's repository
 * 7. Directory name inference - matches project slugs with word boundaries
 *
 * @param options - Resolution options with org, project, and cwd
 * @returns Resolved target, or null if resolution failed
 * @throws Error if only one of org/project is provided
 */
export async function resolveOrgAndProject(
  options: ResolveOptions,
): Promise<ResolvedTarget | null> {
  return await withTracingSpan(
    "resolveOrgAndProject",
    "resolve",
    // Priority-based resolution cascade requires sequential checks.
    async (span) => {
      const { org, project, cwd } = options;

      // 1. CLI flags take priority (both must be provided together)
      if (org && project) {
        span.setAttribute("resolve.method", "flags");
        return withTelemetryContext({
          org,
          project,
          orgDisplay: org,
          projectDisplay: project,
        });
      }

      // Error if only one flag is provided — not an auto-detect failure
      if (org || project) {
        throw new ContextError(
          "Organization and project",
          options.usageHint ?? sentry`<command> <org>/<project>`,
          [],
        );
      }

      // 2. SENTRY_ORG / SENTRY_PROJECT environment variables
      const envVars = resolveFromEnvVars();
      if (envVars?.project) {
        span.setAttribute("resolve.method", "env_vars");
        return withTelemetryContext({
          org: envVars.org,
          project: envVars.project,
          orgDisplay: envVars.org,
          projectDisplay: envVars.project,
          detectedFrom: envVars.detectedFrom,
        });
      }

      // 3. .sentryclirc config file
      const rcConfig = await loadSentryCliRc(cwd);
      if (rcConfig.org && rcConfig.project) {
        span.setAttribute("resolve.method", "sentryclirc");
        return withTelemetryContext({
          org: rcConfig.org,
          project: rcConfig.project,
          orgDisplay: rcConfig.org,
          projectDisplay: rcConfig.project,
          detectedFrom: `${CONFIG_FILENAME} (${rcConfig.sources.project})`,
        });
      }

      // 4. DSN auto-detection. DSNs in the current project beat the global
      //    saved defaults, which were saved in some other directory.
      // oxlint-disable-next-line sentry-cli/no-silent-catch -- grandfathered silent catch — see #1531; drain by adding log.debug()/log.warn() or re-throwing.
      try {
        const dsnResult = await resolveFromDsn(cwd);
        if (dsnResult) {
          span.setAttribute("resolve.method", "dsn");
          // Not awaited: linking runs alongside the command and never rejects.
          void saveRepositoryLink(cwd, dsnResult);
          return withTelemetryContext(dsnResult);
        }
      } catch {
        // Fall through to the saved defaults
      }

      // 5. Config defaults
      const defaultTarget = savedDefaultTarget();
      if (defaultTarget) {
        span.setAttribute("resolve.method", "defaults");
        return withTelemetryContext(defaultTarget);
      }

      // 6. Projects linked to the git remote's repository
      const linked = await inferFromRepository(cwd);
      const [strongest] = linked.targets;
      if (strongest) {
        span.setAttribute("resolve.method", "repository");
        return withTelemetryContext({
          ...strongest,
          detectedFrom:
            linked.targets.length > 1
              ? `${strongest.detectedFrom} (1 of ${linked.targets.length} linked projects)`
              : strongest.detectedFrom,
        });
      }

      // 7. Fallback: infer from directory name
      const inferred = await inferFromDirectoryName(cwd);
      const [first] = inferred.targets;
      if (!first) {
        // 8. Authenticated last resort: if the account has exactly one
        //    accessible org with exactly one project, that pair is the only
        //    possible target — use it instead of failing. This removes the
        //    "Could not auto-detect organization and project" dead-end for
        //    single-org/single-project accounts (CLI-3B). Callers that rely on
        //    a null return (e.g. event view's cross-org search) are unaffected:
        //    this only ever turns a null into a uniquely-determined target.
        const sole = await resolveSoleAccountTarget();
        if (sole) {
          span.setAttribute("resolve.method", "account_sole");
          return withTelemetryContext(sole);
        }
        span.setAttribute("resolve.method", "none");
        return null;
      }

      span.setAttribute("resolve.method", "inference");
      // If multiple matches, note it in detectedFrom
      return withTelemetryContext({
        ...first,
        detectedFrom:
          inferred.targets.length > 1
            ? `${first.detectedFrom} (1 of ${inferred.targets.length} matches)`
            : first.detectedFrom,
      });
    },
    { "resolve.mode": "single" },
  );
}

/**
 * Build a {@link ResolvedTarget} from an org/project pair, filling display
 * names and the numeric project ID from the fetched API objects.
 */
function toAccountTarget(
  org: SentryOrganization,
  project: SentryProject,
  detectedFrom: string,
): ResolvedTarget {
  return {
    org: org.slug,
    project: project.slug,
    projectId: toNumericId(project.id),
    orgDisplay: org.name || org.slug,
    projectDisplay: project.name || project.slug,
    projectData: project,
    detectedFrom,
  };
}

/**
 * Last-resort resolution for authenticated users: when the account has exactly
 * one accessible organization containing exactly one project, that pair is the
 * only possible target, so return it instead of failing auto-detection.
 *
 * Returns `null` when not authenticated, when a lookup fails, or when there is
 * more than one (or zero) org/project — in those cases the choice is genuinely
 * ambiguous and must be made explicitly or via {@link resolveOrgProjectOrGuide}.
 *
 * This never throws and never prompts, so it is safe to call from the shared
 * {@link resolveOrgAndProject} cascade without affecting callers that depend on
 * a `null` return.
 */
async function resolveSoleAccountTarget(): Promise<ResolvedTarget | null> {
  if (!isAuthenticated()) {
    return null;
  }
  try {
    const org = await fetchSoleOrganization();
    if (!org) {
      return null;
    }
    const projects = await listProjects(org.slug);
    const project = projects.length === 1 ? projects[0] : undefined;
    if (!project) {
      return null;
    }
    return toAccountTarget(org, project, "your only accessible org/project");
  } catch (error) {
    log.debug("Account-based auto-detect failed", error);
    return null;
  }
}

/** The account's only accessible organization, or `undefined` for zero or several. */
async function fetchSoleOrganization(): Promise<
  SentryOrganization | undefined
> {
  const orgs = await listOrganizations();
  return orgs.length === 1 ? orgs[0] : undefined;
}

/**
 * Last-resort org resolution for authenticated users: when the account can
 * reach exactly one organization, it is the only possible org for an
 * org-scoped command, so use it instead of failing auto-detection (CLI-3B).
 *
 * Returns `null` when not authenticated, when the lookup fails, or when the
 * account has zero or several organizations. Never throws and never prompts.
 */
async function resolveSoleOrg(): Promise<ResolvedOrg | null> {
  if (!isAuthenticated()) {
    return null;
  }
  try {
    const org = await fetchSoleOrganization();
    if (!org) {
      return null;
    }
    setOrgProjectContext([org.slug], []);
    return { org: org.slug, detectedFrom: "your only accessible organization" };
  } catch (error) {
    log.debug("Account-based org auto-detect failed", error);
    return null;
  }
}

/**
 * Whether an interactive org/project picker may be shown. When `override` is
 * provided (e.g. derived from `--json`) it wins. Otherwise the picker is only
 * offered when JSON output is not active (so it never blocks a scripted run or
 * corrupts stdout JSON) **and** both stdin and stdout are TTYs (so piped or
 * redirected invocations never block on a prompt).
 */
function canPromptForTarget(override?: boolean): boolean {
  if (override !== undefined) {
    return override;
  }
  return canShowSelectPrompt();
}

/**
 * Prompt the user to filter and pick a value from a list, returning the selected
 * value or `null` if cancelled. A single-element list is auto-selected without
 * prompting.
 */
async function promptSelect(
  message: string,
  options: { label: string; value: string }[],
): Promise<string | null> {
  const sole = options[0];
  if (options.length === 1 && sole) {
    return sole.value;
  }
  return await selectWithFilter({ message, options });
}

/**
 * Interactively resolve an org/project for authenticated users and persist the
 * choice as the default. Returns `null` when not authenticated, when the
 * account has no accessible orgs/projects, or when the user cancels.
 */
async function promptForOrgProject(): Promise<ResolvedTarget | null> {
  if (!isAuthenticated()) {
    return null;
  }

  let orgs: SentryOrganization[];
  try {
    orgs = await listOrganizations();
  } catch (error) {
    log.debug("Failed to list organizations for interactive picker", error);
    return null;
  }
  if (orgs.length === 0) {
    return null;
  }

  const orgSlug = await promptSelect(
    "Select an organization:",
    orgs.map((o) => ({ label: o.name || o.slug, value: o.slug })),
  );
  if (!orgSlug) {
    return null;
  }
  const org = orgs.find((o) => o.slug === orgSlug);
  if (!org) {
    return null;
  }

  let projects: SentryProject[];
  try {
    projects = await listProjects(orgSlug);
  } catch (error) {
    log.debug("Failed to list projects for interactive picker", error);
    return null;
  }
  if (projects.length === 0) {
    throw new ResolutionError(
      `Organization '${orgSlug}'`,
      "has no accessible projects",
      sentry`project list ${orgSlug}/`,
    );
  }

  const projectSlug = await promptSelect(
    "Select a project:",
    projects.map((p) => ({ label: p.name || p.slug, value: p.slug })),
  );
  if (!projectSlug) {
    return null;
  }
  const project = projects.find((p) => p.slug === projectSlug);
  if (!project) {
    return null;
  }

  // Persist as the default so the user is not prompted again. Best-effort: a
  // read-only DB must not fail the command after a successful selection.
  try {
    setDefaultOrganization(orgSlug);
    setDefaultProject(projectSlug);
    log.info(
      `Saved ${orgSlug}/${projectSlug} as your default. Change it with: ${sentry`cli defaults org <slug>`}`,
    );
  } catch (error) {
    log.debug("Failed to persist selected org/project as default", error);
  }

  return toAccountTarget(org, project, "interactive selection");
}

/** Bound discovery work and error output when the account has many organizations. */
const CONTEXT_ORG_LIMIT = 3;

/** Number of explicit project candidates requested from each organization. */
const CONTEXT_PROJECT_LIMIT = 3;

/** Bounded project suggestions and an optional diagnostic for one organization. */
type ContextProjectCandidates = {
  /** Explicit org/project values that the caller may choose. */
  targets: string[];
  /** Explains incomplete discovery without claiming the shown targets are exhaustive. */
  note?: string | undefined;
};

/** Fetch one page of project candidates without turning discovery failures into command failures. */
async function getContextProjectCandidates(
  org: string,
): Promise<ContextProjectCandidates> {
  try {
    const { data, nextCursor } = await listProjectsPaginated(org, {
      perPage: CONTEXT_PROJECT_LIMIT,
    });
    const targets = data
      .slice(0, CONTEXT_PROJECT_LIMIT)
      .map((project) => `${org}/${project.slug}`);
    if (nextCursor || data.length > targets.length) {
      return {
        targets,
        note: `More projects are available in '${org}'.`,
      };
    }
    return {
      targets,
      note:
        targets.length === 0
          ? `No accessible projects were returned for '${org}'.`
          : undefined,
    };
  } catch (error) {
    log.debug(`Failed to list project candidates for '${org}'`, error);
    return {
      targets: [],
      note: `Could not list projects in '${org}'.`,
    };
  }
}

/**
 * Suggest explicit targets after detection fails, preserving any known org scope.
 * Discovery is bounded to one project page for each of at most three orgs. The
 * suggestions never select a target or save defaults, even if only one is shown.
 */
async function buildAccountContextError(
  usageHint: string,
  options: Partial<
    Pick<ResolveOptions, "cwd" | "org" | "formatRecoveryCommand">
  >,
): Promise<ContextError> {
  let orgs: string[];
  try {
    const scopedOrg =
      options.org ??
      (options.cwd ? (await resolveOrg({ cwd: options.cwd }))?.org : undefined);
    orgs = scopedOrg
      ? [scopedOrg]
      : (await listOrganizations()).map((org) => org.slug);
  } catch (error) {
    log.debug("Failed to discover organizations for context error", error);
    return new ContextError("Organization and project", usageHint);
  }
  if (orgs.length === 0) {
    return new ContextError("Organization and project", usageHint);
  }

  const shownOrgs = orgs.slice(0, CONTEXT_ORG_LIMIT);
  const candidates = await Promise.all(
    shownOrgs.map(getContextProjectCandidates),
  );
  const targets = candidates.flatMap((candidate) => candidate.targets);
  const alternatives: string[] = [];
  const [exampleTarget, ...otherTargets] = targets;
  const exampleOrg = exampleTarget?.split("/")[0] ?? shownOrgs[0];
  const otherOrgs = shownOrgs.filter((org) => org !== exampleOrg);
  const recoveryCommand = exampleTarget
    ? options.formatRecoveryCommand?.(exampleTarget)
    : undefined;
  if (recoveryCommand !== undefined) {
    alternatives.push(`Retry example:\n    ${recoveryCommand}`);
  }
  if (otherOrgs.length > 0) {
    alternatives.push(`Other available orgs: ${otherOrgs.join(", ")}`);
  }
  if (recoveryCommand !== undefined) {
    if (otherTargets.length > 0) {
      alternatives.push(`Other available projects: ${otherTargets.join(", ")}`);
    }
  } else if (targets.length > 0) {
    alternatives.push(
      `Choose an explicit target:\n${targets.map((target) => `    ${target}`).join("\n")}`,
    );
  }
  alternatives.push(
    `List projects example: ${sentry`project list ${shellQuote(`${exampleOrg}/`)}`}`,
  );
  const notes = candidates.flatMap((candidate) =>
    candidate.note ? [candidate.note] : [],
  );
  if (shownOrgs.length < orgs.length) {
    notes.push(`Showing ${shownOrgs.length} of ${orgs.length} organizations.`);
    alternatives.push(`List all organizations: ${sentry`org list`}`);
  }
  return new ContextError(
    "Organization and project",
    usageHint,
    alternatives,
    notes.length > 0 ? notes.join(" ") : undefined,
  );
}

/**
 * Guide the user to a target after auto-detection has already failed.
 *
 * Call this only when `resolveOrgAndProject` (or `resolveAllTargets`) returned
 * no target. In order it:
 *
 * 1. Offers an interactive org/project picker (TTY only; saves the choice as a
 *    default), then
 * 2. For authenticated users, throws a {@link ContextError} with explicit
 *    project candidates within any known organization scope, otherwise
 * 3. Throws the standard auto-detect {@link ContextError}.
 *
 * Kept separate from {@link resolveOrgAndProject} so callers that mock the
 * resolver in tests (and rely on its `null` return, e.g. event view's cross-org
 * search) keep working — this is only invoked on the explicit failure path.
 *
 * @throws {ContextError} When the target cannot be resolved or chosen.
 * @throws {ResolutionError} When the interactively-selected organization has no
 *   accessible projects.
 */
export async function guideOrgProjectFailure(
  options: Pick<
    ResolveOptions,
    "usageHint" | "interactive" | "org" | "formatRecoveryCommand"
  > &
    Partial<Pick<ResolveOptions, "cwd">>,
): Promise<ResolvedTarget> {
  const usageHint = options.usageHint ?? sentry`<command> <org>/<project>`;

  if (canPromptForTarget(options.interactive)) {
    const picked = await promptForOrgProject();
    if (picked) {
      return withTelemetryContext(picked);
    }
  }

  if (isAuthenticated()) {
    throw await buildAccountContextError(usageHint, options);
  }
  throw new ContextError("Organization and project", usageHint);
}

/**
 * Resolve an org/project target, guiding the user when auto-detection fails.
 *
 * Drop-in replacement for the `resolveOrgAndProject(...)` + "throw
 * `ContextError` on null" pattern, combining {@link resolveOrgAndProject} with
 * {@link guideOrgProjectFailure}.
 *
 * @throws {ContextError} When the target cannot be resolved or chosen.
 */
export async function resolveOrgProjectOrGuide(
  options: ResolveOptions,
): Promise<ResolvedTarget> {
  const resolved = await resolveOrgAndProject(options);
  return resolved ?? (await guideOrgProjectFailure(options));
}

/** Resolve an explicitly configured org, without inferring one from a DSN. */
export async function resolveConfiguredOrg(
  options: ResolveOrgOptions,
): Promise<ResolvedOrg | null> {
  const { org, cwd } = options;

  // 1. CLI flag takes priority
  if (org) {
    setOrgProjectContext([org], []);
    return { org };
  }

  // 2. SENTRY_ORG / SENTRY_PROJECT environment variables
  const envVars = resolveFromEnvVars();
  if (envVars) {
    setOrgProjectContext([envVars.org], []);
    return { org: envVars.org, detectedFrom: envVars.detectedFrom };
  }

  // 3. .sentryclirc config file (org only)
  const rcConfig = await loadSentryCliRc(cwd);
  if (rcConfig.org) {
    setOrgProjectContext([rcConfig.org], []);
    return {
      org: rcConfig.org,
      detectedFrom: `${CONFIG_FILENAME} (${rcConfig.sources.org})`,
    };
  }

  // 4. Config defaults
  const defaultOrg = getDefaultOrganization();
  if (defaultOrg) {
    setOrgProjectContext([defaultOrg], []);
    return { org: defaultOrg };
  }

  return null;
}

/**
 * Resolve an org from arguments, environment, .sentryclirc, defaults, then DSN,
 * then the account's only accessible organization.
 * Configured context takes precedence over automatic detection.
 */
export async function resolveOrg(
  options: ResolveOrgOptions,
): Promise<ResolvedOrg | null> {
  const configured = await resolveConfiguredOrg(options);
  if (configured) {
    return configured;
  }

  // 5. DSN auto-detection
  // oxlint-disable-next-line sentry-cli/no-silent-catch -- grandfathered silent catch — see #1531; drain by adding log.debug()/log.warn() or re-throwing.
  try {
    const result = await resolveOrgFromDsn(options.cwd);
    if (result) {
      // resolveOrgFromDsn may return a bare numeric org ID when the project
      // cache is cold. Normalize to a slug so API endpoints that reject
      // numeric IDs (e.g., dashboards) work correctly.
      const resolvedOrg = await normalizeNumericOrg(result.org);
      if (resolvedOrg) {
        setOrgProjectContext([resolvedOrg], []);
        return { org: resolvedOrg, detectedFrom: result.detectedFrom };
      }
      // The DSN names an org none of the user's organizations match (often a
      // placeholder DSN like o123.ingest.sentry.io/456). Don't send it to the
      // API; fall through to the account's organizations instead.
      log.warn(
        `Ignoring organization ID '${result.org}' from ${result.detectedFrom}: none of your organizations has this ID`,
      );
    }
  } catch {
    // Fall through to the account's organizations
  }

  // 6. Authenticated last resort, like step 7 of resolveOrgAndProject: an
  //    account with exactly one accessible org has no other org to pick
  //    (CLI-3B). This only ever turns a null into a uniquely-determined org.
  return await resolveSoleOrg();
}

/** Fetch and verify the full project selected by fuzzy recovery. */
async function resolveFuzzyProjectBoundSlug(
  resolution: Extract<ProjectSearchTargetResolution, { kind: "fuzzy-project" }>,
  projectSlug: string,
  usageHint: string,
): Promise<{ org: string; project: string; projectData: SentryProject }> {
  const project = await withAuthGuard(() =>
    getProject(resolution.org, resolution.project),
  );
  if (project.ok) {
    return withTelemetryContext({
      org: resolution.org,
      project: resolution.project,
      projectData: project.value,
    });
  }
  const defaultHint = isAllDigits(projectSlug)
    ? "No project with this ID was found — check the ID or use the project slug instead"
    : "Check that you have access to a project with this slug";
  throw new ResolutionError(
    `Project "${resolution.displaySlug}"`,
    "not found",
    usageHint,
    [
      `Similar project '${resolution.org}/${resolution.project}' was found but could not be accessed`,
      defaultHint,
    ],
  );
}

/**
 * Search for a project by slug across all accessible organizations.
 *
 * Common resolution step used by commands that accept a bare project slug
 * (e.g., `sentry event view frontend <id>`). Throws helpful errors when
 * the project isn't found or exists in multiple orgs.
 *
 * @param projectSlug - Project slug to search for
 * @param usageHint - Usage example shown in error messages
 * @param disambiguationExample - Example command for multi-org disambiguation
 * @param originalSlug - Original user input before normalization
 * @returns Resolved org, project slugs, and full project data
 * @throws {ContextError} If no project found
 * @throws {ValidationError} If project exists in multiple organizations
 */
export async function resolveProjectBoundSlug(
  projectSlug: string,
  usageHint: string,
  disambiguationExample?: string,
  /** Original user input before normalization — used for clearer messages. */
  originalSlug?: string,
): Promise<{ org: string; project: string; projectData: SentryProject }> {
  const parsed: ParsedProjectSearch = {
    type: "project-search",
    projectSlug,
    ...(originalSlug !== undefined && { originalSlug }),
  };
  const resolution = await classifyProjectSearchTarget(parsed);

  if (resolution.kind === "organization") {
    throw new ResolutionError(
      `'${projectSlug}'`,
      "is an organization, not a project",
      usageHint.replace("<org>/<project>", `${projectSlug}/<project>`),
      [
        `List projects: ${sentry`project list ${projectSlug}/`}`,
        `Specify a project: ${projectSlug}/<project>`,
      ],
    );
  }

  if (resolution.kind === "fuzzy-project") {
    return await resolveFuzzyProjectBoundSlug(
      resolution,
      projectSlug,
      usageHint,
    );
  }

  if (resolution.kind === "not-found") {
    let suggestions =
      resolution.suggestions.length > 0
        ? resolution.suggestions
        : ["Check that you have access to a project with this slug"];
    if (isAllDigits(projectSlug)) {
      suggestions = [
        "No project with this ID was found — check the ID or use the project slug instead",
      ];
    }
    throw new ResolutionError(
      `Project "${resolution.displaySlug}"`,
      "not found",
      usageHint,
      suggestions,
    );
  }

  const { projects } = resolution;
  if (projects.length > 1) {
    const orgList = projects.map((p) => `  ${p.orgSlug}/${p.slug}`).join("\n");
    const example = disambiguationExample
      ? `\n\nExample: ${disambiguationExample}`
      : "";
    throw new ValidationError(
      `Project "${resolution.displaySlug}" exists in multiple organizations.\n\n` +
        `Specify the organization:\n${orgList}${example}`,
      "project.ambiguous_org",
    );
  }
  const foundProject = projects[0];

  // When a numeric project ID resolved successfully, hint about using the slug
  if (isAllDigits(projectSlug) && foundProject.slug !== projectSlug) {
    log.warn(
      `Tip: Resolved project ID ${projectSlug} to ${foundProject.orgSlug}/${foundProject.slug}. ` +
        "Use the slug form for faster lookups.",
    );
  }

  // Strip orgSlug (from ProjectWithOrg) so projectData is a clean SentryProject
  // — prevents leaking the extra field into JSON output when callers spread it.
  const { orgSlug: _org, ...projectData } = foundProject;
  return withTelemetryContext({
    org: foundProject.orgSlug,
    project: foundProject.slug,
    projectData,
  });
}

/** Result of resolving organizations to fetch from for listing commands */
export type OrgListResolution = {
  /** Organization slugs to list from */
  orgs: string[];
  /** Optional multi-org footer to display after listing */
  footer?: string | undefined;
  /** Number of self-hosted DSNs that could not be resolved */
  skippedSelfHosted?: number | undefined;
};

/**
 * Resolve which organizations to fetch data from for listing commands (team, repo).
 *
 * Resolution priority:
 * 1. Explicit org flag → use that single org
 * 2. SENTRY_ORG / SENTRY_PROJECT env vars → use that org
 * 3. `.sentryclirc` config file → use org from config
 * 4. Config default org → use that org
 * 5. DSN auto-detection → extract unique orgs from detected targets
 * 6. No context found → empty list (caller must decide to show all orgs or error)
 *
 * @param orgFlag - Explicit org slug from CLI positional arg, or undefined
 * @param cwd - Current working directory for DSN detection
 * @returns Orgs to fetch and optional display metadata
 */
export async function resolveOrgsForListing(
  orgFlag: string | undefined,
  cwd: string,
): Promise<OrgListResolution> {
  if (orgFlag) {
    setOrgProjectContext([orgFlag], []);
    return { orgs: [orgFlag] };
  }

  // 2. SENTRY_ORG / SENTRY_PROJECT environment variables
  const envVars = resolveFromEnvVars();
  if (envVars) {
    setOrgProjectContext([envVars.org], []);
    return { orgs: [envVars.org] };
  }

  // 3. .sentryclirc config file
  const rcConfig = await loadSentryCliRc(cwd);
  if (rcConfig.org) {
    setOrgProjectContext([rcConfig.org], []);
    return { orgs: [rcConfig.org] };
  }

  // 4. Config defaults
  const defaultOrg = getDefaultOrganization();
  if (defaultOrg) {
    setOrgProjectContext([defaultOrg], []);
    return { orgs: [defaultOrg] };
  }

  const targetsResult = await withAuthGuard(() => resolveAllTargets({ cwd }));
  if (targetsResult.ok) {
    const { targets, footer, skippedSelfHosted } = targetsResult.value;
    if (targets.length > 0) {
      const uniqueOrgs = [
        ...new Set(targets.map((t: ResolvedTarget) => t.org)),
      ];
      setOrgProjectContext(uniqueOrgs, []);
      return { orgs: uniqueOrgs, footer, skippedSelfHosted };
    }
    return { orgs: [], skippedSelfHosted };
  }

  return { orgs: [] };
}

/** Resolved org and project returned by a project-bound resolver. */
export type ResolvedProjectBoundTarget = {
  /** Organization slug */
  org: string;
  /** Project slug */
  project: string;
  /** Full project data when resolved via project-search (avoids redundant re-fetch) */
  projectData?: SentryProject;
};

/**
 * The target `<org>/`, without a project, in a command that reads one project.
 *
 * @param required - Thrown when the organization's server needs a project
 * @returns The organization with an empty project, which its server chooses
 */
export function targetWithoutProject(
  org: string,
  required: ContextError,
): ResolvedProjectBoundTarget {
  if (!serverOf(org).projectOptional) {
    throw required;
  }
  return withTelemetryContext({ org, project: "" });
}

/** Optional request-scoped data for resolving a single project target. */
export type ResolveProjectBoundTargetOptions = {
  /**
   * Classification of the current project-search target.
   *
   * Dispatchers can pass this request-scoped result to avoid repeating API
   * lookups and fuzzy recovery.
   */
  projectSearchResolution?: ProjectSearchTargetResolution;
  /** Usage example supplied by the calling command. */
  usageHint?: string;
};

/**
 * Resolve an org/project target for commands that require a single project
 * (trace list, log list). Rejects `org-all` mode since these commands require
 * a specific project.
 *
 * Handles:
 * - explicit `<org>/<project>` → use directly
 * - project-search `<project>` → find project across all orgs
 * - auto-detect → use DSN detection or config defaults
 * - org-all `@local/` → an empty project
 * - org-all `<org>/` → throw ContextError asking for a specific project
 *
 * @param parsed - Parsed org/project argument
 * @param cwd - Current working directory for DSN auto-detection
 * @param commandName - Command name used in error messages (e.g., "trace list")
 * @param options - Optional request-scoped project-search classification
 * @returns Resolved org and project slugs
 * @throws {ContextError} When target cannot be resolved or org-all is used
 */
export async function resolveProjectBoundTarget(
  parsed: ParsedOrgProject,
  cwd: string,
  commandName: string,
  options: ResolveProjectBoundTargetOptions = {},
): Promise<ResolvedProjectBoundTarget> {
  const usageHint = options.usageHint ?? sentry`${commandName} <org>/<project>`;

  switch (parsed.type) {
    case "explicit": {
      const org = await resolveEffectiveOrg(parsed.org);
      return withTelemetryContext({ org, project: parsed.project });
    }

    case "org-all":
      return targetWithoutProject(
        parsed.org,
        new ContextError(
          "Project",
          sentry`${commandName} ${parsed.org}/<project>`,
          [],
        ),
      );

    case "project-search": {
      const resolution =
        options.projectSearchResolution ??
        (await classifyProjectSearchTarget(parsed));

      if (resolution.kind === "organization") {
        throw new ResolutionError(
          `'${parsed.projectSlug}'`,
          "is an organization, not a project",
          sentry`${commandName} ${parsed.projectSlug}/<project>`,
          [`List projects: ${sentry`project list ${parsed.projectSlug}/`}`],
        );
      }

      if (resolution.kind === "fuzzy-project") {
        return withTelemetryContext({
          org: resolution.org,
          project: resolution.project,
        });
      }

      if (resolution.kind === "not-found") {
        throw new ResolutionError(
          `Project '${resolution.displaySlug}'`,
          "not found",
          usageHint,
          projectSearchNotFoundSuggestions(resolution),
        );
      }

      const { projects } = resolution;
      if (projects.length > 1) {
        const projectOptions = projects
          .map((m) => `  ${sentry`${commandName} ${m.orgSlug}/${m.slug}`}`)
          .join("\n");
        throw new ResolutionError(
          `Project '${resolution.displaySlug}'`,
          "is ambiguous",
          sentry`${commandName} <org>/${parsed.projectSlug}`,
          [
            `Found in ${projects.length} organizations. Specify one:\n${projectOptions}`,
          ],
        );
      }

      const match = projects[0];
      const { orgSlug: _org, ...matchData } = match;
      return withTelemetryContext({
        org: match.orgSlug,
        project: match.slug,
        projectData: matchData,
      });
    }

    case "auto-detect": {
      // resolveOrgProjectOrGuide sets telemetry context and, when
      // auto-detection fails, offers an interactive picker (TTY) or an
      // actionable error listing the user's accessible orgs.
      const resolved = await resolveOrgProjectOrGuide({ cwd, usageHint });
      return { org: resolved.org, project: resolved.project };
    }

    default: {
      const _exhaustiveCheck: never = parsed;
      throw new Error(`Unexpected parsed type: ${_exhaustiveCheck}`);
    }
  }
}

/**
 * Resolve an org/project target from a raw CLI argument string for commands
 * that require a single project (trace list, log list).
 *
 * Convenience wrapper around {@link resolveProjectBoundTarget} that also calls
 * `parseOrgProjectArg` on the raw string argument.
 *
 * @param target - Raw CLI argument string (or undefined for auto-detect)
 * @param cwd - Current working directory for DSN auto-detection
 * @param commandName - Command name used in error messages (e.g., "trace list")
 * @returns Resolved org and project slugs
 */
export function resolveProjectBoundFromArg(
  target: string | undefined,
  cwd: string,
  commandName: string,
): Promise<ResolvedProjectBoundTarget> {
  return resolveProjectBoundTarget(
    parseOrgProjectArg(target),
    cwd,
    commandName,
  );
}

// ---------------------------------------------------------------------------
// Multi-target resolution — shared between project-scoped list commands
// ---------------------------------------------------------------------------

/**
 * Result of resolving targets from a parsed org/project argument.
 * Mirrors the shape used by issue list and alert issue list commands.
 */
export type MultiTargetResolutionResult = {
  targets: ResolvedTarget[];
  footer?: string | undefined;
  skippedSelfHosted?: number | undefined;
  detectedDsns?: DetectedDsn[];
  /** Set instead of `targets` when `orgWideFallback` applied. */
  soleOrg?: string;
};

/** Options for {@link resolveProjectBoundTargets}. */
export type ResolveProjectBoundTargetsOptions = {
  /** Current working directory, for DSN auto-detection. */
  cwd: string;
  /** Usage hint shown in error messages (e.g. "sentry issue list <org>/<project>"). */
  usageHint: string;
  /** Format a retry command for an explicit org/project candidate after detection fails. */
  formatRecoveryCommand?: (target: string) => string;
  /** Request-scoped project-search classification from a dispatcher. */
  projectSearchResolution?: ProjectSearchTargetResolution | undefined;
  /**
   * Auto-detect mode only: enrich targets that lack a numeric `projectId` by
   * fetching from the project API. Useful when env-var / config-default paths
   * do not carry IDs (needed for issue list query filters, not needed for alert list).
   */
  enrichProjectIds?: boolean;
  /**
   * Project-search mode only: reject inputs that look like issue short IDs
   * (e.g. "CLI-123") before attempting cross-org project search.
   */
  checkIssueShortId?: boolean;
  /**
   * Auto-detect mode only: when nothing is detected and the account can reach
   * exactly one organization, return it as `soleOrg` (with no targets) instead
   * of asking for a project. For commands that can run org-wide.
   */
  orgWideFallback?: boolean;
};

/**
 * Resolve one or more {@link ResolvedTarget}s from a parsed org/project argument.
 *
 * Handles all four target modes:
 * - **auto-detect** — DSN detection / config defaults (may resolve multiple projects)
 * - **explicit** — single `org/project` target
 * - **org-all** — all projects in the specified org (trailing slash required)
 * - **project-search** — find a project by slug across all accessible orgs
 *
 * This is the canonical shared implementation used by project-scoped list commands
 * (issue list, alert issue list, …). Pass `opts.enrichProjectIds` or
 * `opts.checkIssueShortId` to enable command-specific behaviour.
 */
// inherent multi-mode target resolution with per-mode error handling
export async function resolveProjectBoundTargets(
  parsed: ReturnType<typeof parseOrgProjectArg>,
  opts: ResolveProjectBoundTargetsOptions,
): Promise<MultiTargetResolutionResult> {
  const {
    cwd,
    usageHint,
    formatRecoveryCommand,
    projectSearchResolution,
    enrichProjectIds,
    checkIssueShortId,
    orgWideFallback,
  } = opts;

  switch (parsed.type) {
    case "auto-detect": {
      const result = await resolveAllTargets({ cwd, usageHint });
      if (
        orgWideFallback &&
        result.targets.length === 0 &&
        !result.skippedSelfHosted
      ) {
        const sole = await resolveSoleOrg();
        if (sole) {
          return { targets: [], soleOrg: sole.org };
        }
      }
      // Only guide when there is genuinely no context. If DSNs WERE found but
      // could not be resolved (self-hosted / no access), `skippedSelfHosted` is
      // set — preserve the empty result so the caller surfaces the
      // inaccessible-DSN error instead of silently resolving a different
      // org/project (which would mask the real problem).
      if (result.targets.length === 0 && !result.skippedSelfHosted) {
        // Offer an interactive picker (TTY) or an actionable error listing the
        // user's accessible orgs, and let a single-org/single-project account
        // resolve automatically (CLI-3B).
        result.targets = [
          await resolveOrgProjectOrGuide({
            cwd,
            usageHint,
            formatRecoveryCommand,
          }),
        ];
      }
      if (enrichProjectIds) {
        result.targets = await Promise.all(
          result.targets.map(async (t) => {
            if (t.projectId !== undefined) {
              return t;
            }
            try {
              const info = await getProject(t.org, t.project);
              const id = toNumericId(info.id);
              return id !== undefined ? { ...t, projectId: id } : t;
            } catch (error) {
              logger.debug(
                `Failed to enrich project ID for ${t.org}/${t.project}`,
                error,
              );
              return t;
            }
          }),
        );
      }
      return result;
    }

    case "explicit": {
      // Resolve DSN-style org identifiers (e.g. "o1081365" → "my-org") before
      // hitting the API, mirroring resolveProjectBoundTarget's explicit branch.
      const org = await resolveEffectiveOrg(parsed.org);
      const projectId = await fetchProjectId(org, parsed.project);
      return {
        targets: [
          {
            org,
            project: parsed.project,
            projectId,
            orgDisplay: org,
            projectDisplay: parsed.project,
          },
        ],
      };
    }

    case "org-all": {
      // Resolve DSN-style org identifiers (e.g. "o1081365" → "my-org") before
      // listing projects, so "o123/" works the same as "my-org/".
      const org = await resolveEffectiveOrg(parsed.org);
      const projects = await listProjects(org);
      const targets: ResolvedTarget[] = projects.map((p) => ({
        org,
        project: p.slug,
        projectId: toNumericId(p.id),
        orgDisplay: org,
        projectDisplay: p.name,
      }));

      if (targets.length === 0) {
        throw new ResolutionError(
          `Organization '${org}'`,
          "has no accessible projects",
          sentry`project list ${org}/`,
          ["Check that you have access to projects in this organization"],
        );
      }

      return {
        targets,
        footer:
          targets.length > 1
            ? `Showing results from ${targets.length} projects in ${org}`
            : undefined,
      };
    }

    case "project-search": {
      const displaySlug = parsed.originalSlug ?? parsed.projectSlug;

      if (
        checkIssueShortId &&
        looksLikeIssueShortId(displaySlug, { ignoreCase: true })
      ) {
        throw new ResolutionError(
          `'${displaySlug}'`,
          "looks like an issue short ID, not a project slug",
          sentry`issue view ${displaySlug}`,
          [
            `To list issues in a project: ${sentry`issue list <org>/<project>`}`,
          ],
        );
      }

      const resolution =
        projectSearchResolution ?? (await classifyProjectSearchTarget(parsed));

      if (resolution.kind === "organization") {
        const prefix = usageHint.split(" <")[0];
        throw new ResolutionError(
          `'${parsed.projectSlug}'`,
          "is an organization, not a project",
          `${prefix} ${parsed.projectSlug}/`,
          [
            `List projects: ${sentry`project list ${parsed.projectSlug}/`}`,
            `Specify a project: ${prefix} ${parsed.projectSlug}/<project>`,
          ],
        );
      }

      if (resolution.kind === "fuzzy-project") {
        const projectId = await fetchProjectId(
          resolution.org,
          resolution.project,
        );
        const targets: ResolvedTarget[] = [
          {
            org: resolution.org,
            project: resolution.project,
            projectId,
            orgDisplay: resolution.org,
            projectDisplay: resolution.project,
          },
        ];
        setOrgProjectContext([resolution.org], [resolution.project]);
        return { targets };
      }

      if (resolution.kind === "not-found") {
        throw new ResolutionError(
          `Project '${displaySlug}'`,
          "not found",
          usageHint,
          projectSearchNotFoundSuggestions(resolution),
        );
      }

      const matches = resolution.projects;
      const targets: ResolvedTarget[] = matches.map((m) => ({
        org: m.orgSlug,
        project: m.slug,
        projectId: toNumericId(m.id),
        orgDisplay: m.orgSlug,
        projectDisplay: m.name,
      }));

      const uniqueOrgs = [...new Set(targets.map((t) => t.org))];
      const uniqueProjects = [...new Set(targets.map((t) => t.project))];
      setOrgProjectContext(uniqueOrgs, uniqueProjects);

      return {
        targets,
        footer:
          matches.length > 1
            ? `Found '${parsed.projectSlug}' in ${matches.length} organizations`
            : undefined,
      };
    }

    default: {
      const _exhaustive: never = parsed;
      throw new Error(
        `Unexpected parsed type: ${(_exhaustive as { type: string }).type}`,
      );
    }
  }
}

/** Resolved org and optional project — used by commands that accept org-all mode. */
export type ResolvedOrgOptionalTarget = {
  /** Organization slug */
  org: string;
  /** Project slug (absent in org-all and auto-detect modes) */
  project?: string;
  /** Full project data when resolved via project-search (avoids redundant re-fetch) */
  projectData?: SentryProject;
};

/**
 * Resolve an org/project target for commands that accept org-all mode
 * (e.g., `sentry span explore`). Unlike {@link resolveProjectBoundTarget}, this
 * function allows `org-all` and `auto-detect` modes to resolve to an
 * org-only result without requiring a project.
 *
 * Handles:
 * - explicit `<org>/<project>` → delegate to {@link resolveProjectBoundTarget}
 * - project-search `<project>` → the project when one matches; the
 *   organization only when none does and the slug is an org
 * - org-all `<org>/` → resolve the org slug only
 * - auto-detect → resolve org only (no project required)
 *
 * @param parsed - Parsed org/project argument
 * @param cwd - Current working directory for DSN auto-detection
 * @param commandName - Command name used in error messages (e.g., "explore")
 * @returns Resolved org and optional project slugs
 * @throws {ContextError} When target cannot be resolved
 */
export async function resolveOrgOptionalTarget(
  parsed: ParsedOrgProject,
  cwd: string,
  commandName: string,
  usageHint = sentry`${commandName} <target>`,
): Promise<ResolvedOrgOptionalTarget> {
  // org-all: resolve the org slug only
  if (parsed.type === "org-all") {
    const org = await resolveEffectiveOrg(parsed.org);
    return withTelemetryContext({ org });
  }

  // auto-detect: resolve org only (no project required)
  if (parsed.type === "auto-detect") {
    const resolved = await resolveOrg({ cwd });
    if (!resolved) {
      throw new ContextError("Organization", usageHint, [
        "SENTRY_ORG environment variable",
        sentry`cli defaults`,
      ]);
    }
    return withTelemetryContext({ org: resolved.org });
  }

  // Bare slug: a project with that name wins. The organization is used
  // only when the search finds no project. `<org>/` is already org-all.
  if (
    parsed.type === "project-search" &&
    parsed.org === undefined &&
    parsed.originalSlug === undefined
  ) {
    const resolution = await classifyProjectSearchTarget(parsed);
    if (resolution.kind === "organization") {
      log.warn(
        `'${resolution.org}' is an organization, not a project. Using organization '${resolution.org}'.`,
      );
      return withTelemetryContext({ org: resolution.org });
    }
    return await resolveProjectBoundTarget(parsed, cwd, commandName, {
      projectSearchResolution: resolution,
      usageHint,
    });
  }

  // explicit, scoped search, and display names
  return await resolveProjectBoundTarget(parsed, cwd, commandName, {
    usageHint,
  });
}

/**
 * Resolve a target for a command whose API is organization-scoped.
 *
 * Bare targets still follow project-first precedence: a matching project
 * contributes its parent organization, while an exact organization is used
 * only after the project search misses.
 */
export async function resolveOrgOnlyTarget(
  parsed: ParsedOrgProject,
  cwd: string,
  commandName: string,
  usageHint = sentry`${commandName} <target>`,
): Promise<string> {
  if (parsed.type === "auto-detect") {
    const resolved = await resolveOrg({ cwd });
    if (!resolved) {
      throw new ContextError("Organization", usageHint);
    }
    return resolved.org;
  }
  const resolved = await resolveOrgOptionalTarget(
    parsed,
    cwd,
    commandName,
    usageHint,
  );
  return resolved.org;
}

/**
 * Resolve an org/project target from a raw CLI argument string for commands
 * that accept org-all mode (e.g., `sentry span explore`).
 *
 * Convenience wrapper around {@link resolveOrgOptionalTarget} that also calls
 * `parseOrgProjectArg` on the raw string argument.
 *
 * @param target - Raw CLI argument string (or undefined for auto-detect)
 * @param cwd - Current working directory for DSN auto-detection
 * @param commandName - Command name used in error messages (e.g., "explore")
 * @returns Resolved org and optional project slugs
 */
export function resolveOrgOptionalFromArg(
  target: string | undefined,
  cwd: string,
  commandName: string,
): Promise<ResolvedOrgOptionalTarget> {
  return resolveOrgOptionalTarget(parseOrgProjectArg(target), cwd, commandName);
}

/** Parse and resolve a target for an organization-scoped command. */
export function resolveOrgOnlyFromArg(
  target: string | undefined,
  cwd: string,
  commandName: string,
  usageHint?: string,
): Promise<string> {
  return resolveOrgOnlyTarget(
    parseOrgProjectArg(target),
    cwd,
    commandName,
    usageHint,
  );
}
