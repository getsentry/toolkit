/**
 * Shared utilities for issue commands
 *
 * Common functionality used by explain, plan, view, and other issue commands.
 */

import pLimit from "p-limit";
import {
  findIssueInOrgs,
  findProjectsBySlug,
  getAutofixState,
  getIssueByShortId,
  getIssueInOrg,
  getSharedIssue,
  ISSUE_DETAIL_COLLAPSE,
  type IssueSort,
  listIssuesPaginated,
  listOrganizations,
  listOrganizationsUncached,
  ORG_FANOUT_CONCURRENCY,
  triggerRootCauseAnalysis,
  tryGetIssueByShortId,
} from "../../lib/api-client.js";
import { sentry } from "../../lib/app-identity.js";
import type { IssueSelector } from "../../lib/arg-parsing.js";
import { parseText } from "../../lib/completion-target.js";
import {
  clearCachedIssueOrg,
  getCachedIssueOrg,
  setCachedIssueOrg,
} from "../../lib/db/issue-org-cache.js";
import { getProjectByAlias } from "../../lib/db/project-aliases.js";
import { getCachedOrganizations } from "../../lib/db/regions.js";
import { detectAllDsns } from "../../lib/dsn/index.js";
import {
  ApiError,
  type AuthGuardFailure,
  ContextError,
  ResolutionError,
  SeerError,
  withAuthGuard,
} from "../../lib/errors.js";
import { getProgressMessage } from "../../lib/formatters/seer.js";
import {
  type IssueArgument,
  type ParsedIssueArg,
  parseIssueArgument,
} from "../../lib/issue-arguments.js";
import { expandToFullShortId, isShortSuffix } from "../../lib/issue-id.js";
import { isLocalOrg, LOCAL_ORG } from "../../lib/local-server.js";
import { logger } from "../../lib/logger.js";
import { poll } from "../../lib/polling.js";
import { resolveEffectiveOrg } from "../../lib/region.js";
import {
  resolveConfiguredOrg,
  resolveFromDsn,
  resolveOrg,
  resolveOrgAndProject,
  resolveProjectIdsInOrg,
  resolveTargetSlugs,
} from "../../lib/resolve-target.js";
import { applySentryUrlContext } from "../../lib/sentry-url-parser.js";
import { buildIssueUrl } from "../../lib/sentry-web-urls.js";
import { getTargetScope } from "../../lib/target-scope.js";
import { setOrgProjectContext } from "../../lib/telemetry.js";
import { isAllDigits, shellQuote } from "../../lib/utils.js";
import type { SentryIssue } from "../../types/index.js";
import {
  type AutofixState,
  extractRootCauses,
  isSingleRun,
  isTerminalStatus,
} from "../../types/seer.js";

const log = logger.withTag("issue.utils");

/**
 * Map issue identifiers with the standard organization fan-out concurrency.
 *
 * Successful values preserve input order. Partial failures invoke `onError`.
 * If every operation fails, the first error is rethrown without invoking
 * `onError`, avoiding duplicate warning and error output.
 *
 * @param issueArgs - Issue identifiers, parsed
 * @param operation - Async work to perform for each identifier
 * @param onError - Called for each failed identifier
 * @returns Successful operation results in input order
 */
export async function mapIssueArgsConcurrently<T>(
  issueArgs: readonly IssueArgument[],
  operation: (issueArg: IssueArgument) => Promise<T>,
  onError: (issueArg: IssueArgument, reason: unknown) => void,
): Promise<T[]> {
  const limit = pLimit(ORG_FANOUT_CONCURRENCY);
  const settled = await Promise.allSettled(
    issueArgs.map((issueArg) => limit(() => operation(issueArg))),
  );

  const values: T[] = [];
  for (const result of settled) {
    if (result.status === "fulfilled") {
      values.push(result.value);
    }
  }

  if (values.length === 0) {
    const first = settled[0];
    if (first?.status === "rejected") {
      throw first.reason;
    }
  }

  for (let index = 0; index < settled.length; index++) {
    const result = settled[index];
    const issueArg = issueArgs[index];
    if (result?.status === "rejected" && issueArg !== undefined) {
      onError(issueArg, result.reason);
    }
  }

  return values;
}

/**
 * Build a command hint string for error messages.
 *
 * Returns context-aware hints based on the issue ID format:
 * - Already contains `/` (e.g., "saber-ut/103103195") → show as-is (already has context)
 * - Numeric ID (e.g., "123456789") → suggest `<org>/123456789`
 * - Suffix only (e.g., "G") → suggest `<project>-G`
 * - Has dash (e.g., "cli-G") → suggest `<org>/cli-G`
 *
 * @param command - The issue subcommand (e.g., "view", "explain")
 * @param issueId - The user-provided issue ID
 * @param base - Base command prefix (default: "sentry issue")
 * @param trailingArgs - Additional arguments preserved and shell-quoted for retries
 */
export function buildCommandHint(
  command: string,
  issueId: string,
  base = sentry`issue`,
  trailingArgs: readonly string[] = [],
): string {
  return appendCommandArguments(
    buildIssueTargetHint(command, issueId, base),
    trailingArgs,
  );
}

/** Preserve command-specific positionals and flags in issue recovery hints. */
function appendCommandArguments(
  command: string,
  trailingArgs: readonly string[],
): string {
  return [command, ...trailingArgs.map(shellQuote)].join(" ");
}

/** Build the issue target portion without command-specific trailing arguments. */
function buildIssueTargetHint(
  command: string,
  issueId: string,
  base: string,
): string {
  // URLs are self-contained — no enrichment needed
  if (issueId.startsWith("http://") || issueId.startsWith("https://")) {
    return `${base} ${command} ${issueId}`;
  }
  // Selectors already include the @ prefix and are self-contained
  if (issueId.startsWith("@")) {
    return `${base} ${command} <org>/${issueId}`;
  }
  // Input already contains org/project context — show as-is to avoid double-prefixing,
  // unless it's the bare `org/suffix` form (a single slash with a non-project
  // suffix), in which case suggest the correct `org/<project>-suffix` format.
  if (issueId.includes("/")) {
    const slashIdx = issueId.indexOf("/");
    const org = issueId.slice(0, slashIdx);
    const afterSlash = issueId.slice(slashIdx + 1);
    // Only rewrite the genuine `org/suffix` case: a non-empty org, a single
    // slash, and a bare suffix. Skip multi-segment paths (`org/project/id`),
    // `#`-separated forms (`org/project#id`), `@` selectors (`org/@latest`),
    // dashed short IDs (`org/cli-G`), and numeric IDs (`org/123`) — all of
    // those are already fully specified or handled by other branches.
    if (
      org &&
      afterSlash &&
      !afterSlash.includes("/") &&
      !afterSlash.includes("#") &&
      !afterSlash.startsWith("@") &&
      !afterSlash.includes("-") &&
      !isAllDigits(afterSlash)
    ) {
      // Bare suffix after org — guide user to supply a project
      return `${base} ${command} ${org}/<project>-${afterSlash}`;
    }
    return `${base} ${command} ${issueId}`;
  }
  // Numeric IDs always need org context - can't be combined with project
  if (isAllDigits(issueId)) {
    return `${base} ${command} <org>/${issueId}`;
  }
  // Short suffixes can be combined with project prefix
  if (isShortSuffix(issueId)) {
    return `${base} ${command} <project>-${issueId}`;
  }
  // Everything else (has dash) needs org prefix
  return `${base} ${command} <org>/${issueId}`;
}

/** Default timeout in milliseconds (6 minutes) */
const DEFAULT_TIMEOUT_MS = 360_000;

/**
 * Result of resolving an issue ID - includes full issue object.
 * Used by view command which needs the complete issue data.
 */
export type ResolvedIssueResult = {
  /** Resolved organization slug */
  org: string;
  /** Full issue object from API */
  issue: SentryIssue;
};

/** Internal type for strict resolution (org required) */
type StrictResolvedIssue = {
  /** Resolved organization slug */
  org: string;
  /** Full issue object from API */
  issue: SentryIssue;
};

/** Command-specific recovery text shared by issue-style resolvers. */
type IssueCommandContext = {
  /** Primary recovery command for the original input. */
  commandHint: string;
  /** Active issue-style subcommand. */
  command: string;
  /** Command domain used for recovery suggestions. */
  commandBase: string;
  /** Remaining positional arguments and flags to preserve in retry commands. */
  trailingArgs: readonly string[];
};

/**
 * Try to resolve via alias cache.
 * Returns null if the alias is not found in cache or fingerprint doesn't match.
 *
 * @param alias - The project alias (lowercase)
 * @param suffix - The issue suffix (uppercase)
 * @param cwd - Current working directory for DSN detection
 */
async function tryResolveFromAlias(
  alias: string,
  suffix: string,
  cwd: string,
): Promise<StrictResolvedIssue | null> {
  // Detect DSNs to get fingerprint for validation
  const detection = await detectAllDsns(cwd);
  const fingerprint = detection.fingerprint;
  const projectEntry = getProjectByAlias(alias, fingerprint);
  if (!projectEntry) {
    return null;
  }

  const resolvedShortId = expandToFullShortId(suffix, projectEntry.projectSlug);
  const issue = await getIssueByShortId(projectEntry.orgSlug, resolvedShortId, {
    collapse: ISSUE_DETAIL_COLLAPSE,
  });
  return { org: projectEntry.orgSlug, issue };
}

/**
 * Fallback for when the fast shortid fan-out found no matches.
 * Uses findProjectsBySlug to retry on transient failures; when no project
 * slug matches, reports the issue short ID as not found (not the project).
 *
 * @param projectSlug - Project slug parsed from the short ID
 * @param suffix - Issue short-ID suffix
 * @param commandContext - Command-specific recovery text
 */
async function resolveProjectSearchFallback(
  projectSlug: string,
  suffix: string,
  commandContext: IssueCommandContext,
): Promise<StrictResolvedIssue> {
  const { command, commandBase, commandHint, trailingArgs } = commandContext;
  const { projects } = await findProjectsBySlug(projectSlug.toLowerCase());

  if (projects.length === 0) {
    const fullShortId = expandToFullShortId(suffix, projectSlug);
    throw new ResolutionError(
      `Issue '${fullShortId}'`,
      "not found",
      commandHint,
      [
        "No issue with this short ID found in any accessible organization",
        "Check the project prefix and suffix, or use a numeric issue ID",
        `Specify the org: ${appendCommandArguments(`${commandBase} ${command} <org>/${fullShortId}`, trailingArgs)}`,
      ],
    );
  }

  if (projects.length > 1) {
    const orgList = projects.map((p) => p.orgSlug).join(", ");
    throw new ResolutionError(
      `Project '${projectSlug}'`,
      "is ambiguous",
      commandHint,
      [
        `Found in: ${orgList}`,
        `Specify the org: ${appendCommandArguments(`${commandBase} ${command} <org>/${projectSlug}-${suffix}`, trailingArgs)}`,
      ],
    );
  }

  // Project exists — retry the issue lookup. The fast path may have failed
  // due to a transient error (5xx, timeout); retrying here either succeeds
  // or propagates the real error to the user.
  const matchedProject = projects[0];
  if (matchedProject?.orgSlug) {
    const matchedOrg = matchedProject.orgSlug;
    const retryShortId = expandToFullShortId(suffix, matchedProject.slug);
    const issue = await getIssueByShortId(matchedOrg, retryShortId, {
      collapse: ISSUE_DETAIL_COLLAPSE,
    });
    return { org: matchedOrg, issue };
  }

  throw new ResolutionError(
    `Project '${projectSlug}'`,
    "not found",
    commandHint,
  );
}

/** Search the supplied orgs and preserve failures when none could be queried. */
async function findIssuesByShortId(
  orgSlugs: readonly string[],
  fullShortId: string,
): Promise<StrictResolvedIssue[]> {
  const limit = pLimit(ORG_FANOUT_CONCURRENCY);
  const results = await Promise.all(
    orgSlugs.map((org) =>
      limit(() =>
        withAuthGuard(async () => {
          const issue = await tryGetIssueByShortId(org, fullShortId, {
            collapse: ISSUE_DETAIL_COLLAPSE,
          });
          return issue ? { org, issue } : null;
        }),
      ),
    ),
  );

  // If every org failed with a real error (403, 5xx, network timeout),
  // surface it instead of falling through to a misleading "not found".
  // Only throw when ALL results are errors — if some orgs returned clean
  // 404s ({ok: true, value: null}), fall through to the fallback for a
  // precise error message.
  const realErrors = results.filter((r): r is AuthGuardFailure => !r.ok);
  if (realErrors.length === results.length && realErrors.length > 0) {
    const firstError = realErrors[0]?.error;
    if (firstError instanceof Error) {
      throw firstError;
    }
  }

  return results.flatMap((result) =>
    result.ok && result.value ? [result.value] : [],
  );
}

/**
 * Resolve project-search type: search for project across orgs, then fetch issue.
 *
 * Resolution order:
 * 1. Try alias cache (fast, local)
 * 2. Use the configured organization, if any
 * 3. Check DSN detection cache for the matching project
 * 4. Search accessible orgs, refreshing a cached list once on a miss
 * 5. Fall back to findProjectsBySlug for precise error messages
 *
 * @param projectSlug - Project slug to search for
 * @param suffix - Issue suffix (uppercase)
 * @param cwd - Current working directory
 * @param commandContext - Command-specific recovery text
 */
async function resolveProjectSearch(
  projectSlug: string,
  suffix: string,
  cwd: string,
  commandContext: IssueCommandContext,
): Promise<StrictResolvedIssue> {
  const { command, commandBase, commandHint, trailingArgs } = commandContext;
  // 1. Try alias cache first (fast, local lookup)
  const aliasResult = await tryResolveFromAlias(
    projectSlug.toLowerCase(),
    suffix,
    cwd,
  );
  if (aliasResult) {
    return aliasResult;
  }

  const fullShortId = expandToFullShortId(suffix, projectSlug);
  const configured = await resolveConfiguredOrg({ cwd });
  if (configured) {
    const org = await resolveEffectiveOrg(configured.org);
    const issue = await getIssueByShortId(org, fullShortId, {
      collapse: ISSUE_DETAIL_COLLAPSE,
    });
    return { org, issue };
  }

  // Check if DSN detection already resolved this project.
  //    resolveFromDsn() reads from the DSN cache (populated by detectAllDsns
  //    in tryResolveFromAlias above) + project cache. This avoids the expensive
  //    listOrganizations() fan-out when the DSN matches the target project.
  //    Only catch resolveFromDsn errors — getIssueByShortId errors (e.g. 404)
  //    must propagate so we don't duplicate the expensive call via fallback.
  let dsnTarget: Awaited<ReturnType<typeof resolveFromDsn>> | undefined;
  try {
    dsnTarget = await resolveFromDsn(cwd);
  } catch (error) {
    log.debug("DSN resolution failed, falling through to full search", error);
  }
  if (
    dsnTarget &&
    dsnTarget.project.toLowerCase() === projectSlug.toLowerCase()
  ) {
    const issue = await getIssueByShortId(dsnTarget.org, fullShortId, {
      collapse: ISSUE_DETAIL_COLLAPSE,
    });
    return { org: dsnTarget.org, issue };
  }

  // Try resolving the short ID directly across all orgs.
  //    The shortid endpoint validates both project existence and issue existence
  //    in a single call, eliminating the separate getProject() round-trip.
  //    Concurrency-limited to avoid overwhelming the API for enterprise users.
  const hadCachedOrganizations = getCachedOrganizations().length > 0;
  const orgs = await listOrganizations();

  let successes = await findIssuesByShortId(
    orgs.map((org) => org.slug),
    fullShortId,
  );

  // A nonempty cache need not include every accessible org. Refresh once on
  // a miss, and only search orgs not already queried in this invocation.
  if (successes.length === 0 && hadCachedOrganizations) {
    const searchedOrgs = new Set(orgs.map((org) => org.slug));
    const freshOrgs = await listOrganizationsUncached();
    const newOrgSlugs = freshOrgs
      .map((org) => org.slug)
      .filter((org) => !searchedOrgs.has(org));
    successes = await findIssuesByShortId(newOrgSlugs, fullShortId);
  }

  if (successes.length === 1 && successes[0]) {
    return successes[0];
  }

  if (successes.length > 1) {
    const orgList = successes.map((s) => s.org).join(", ");
    throw new ResolutionError(
      `Project '${projectSlug}'`,
      "is ambiguous",
      commandHint,
      [
        `Found in: ${orgList}`,
        `Specify the org: ${appendCommandArguments(`${commandBase} ${command} <org>/${projectSlug}-${suffix}`, trailingArgs)}`,
      ],
    );
  }

  // Fall back to findProjectsBySlug for precise error messages
  //    and retry the issue lookup (handles transient failures).
  return await resolveProjectSearchFallback(
    projectSlug,
    suffix,
    commandContext,
  );
}

/**
 * Resolve suffix-only type using DSN detection for project context. A short
 * ID starts with the project slug, so a target detected by numeric IDs (a
 * SaaS DSN not in the cache) is resolved to its slugs first.
 *
 * @param suffix - The issue suffix (uppercase)
 * @param cwd - Current working directory for DSN detection
 * @param commandHint - Hint for error messages
 */
async function resolveSuffixOnly(
  suffix: string,
  cwd: string,
  commandHint: string,
): Promise<StrictResolvedIssue> {
  const target = await resolveOrgAndProject({ cwd });
  if (!target) {
    throw new ResolutionError(
      `Issue suffix '${suffix}'`,
      "could not be resolved without project context",
      commandHint,
    );
  }
  const { org, project } = await resolveTargetSlugs(target);
  const fullShortId = expandToFullShortId(suffix, project);
  const issue = await getIssueByShortId(org, fullShortId, {
    collapse: ISSUE_DETAIL_COLLAPSE,
  });
  return { org, issue };
}

/**
 * Resolve explicit-org-suffix type: org provided but only suffix given.
 *
 * This format (`org/suffix`) is ambiguous - we have org but no project.
 * We don't use DSN detection here because mixing explicit org with
 * DSN-detected project (which belongs to a potentially different org)
 * would be semantically wrong and confusing.
 *
 * @param org - Explicit organization slug
 * @param suffix - Issue suffix (uppercase)
 * @param commandContext - Command-specific recovery text
 */
function resolveExplicitOrgSuffix(
  org: string,
  suffix: string,
  commandContext: IssueCommandContext,
): never {
  const { command, commandBase, commandHint, trailingArgs } = commandContext;
  throw new ResolutionError(
    `Issue suffix '${suffix}'`,
    "could not be resolved without project context",
    commandHint,
    [
      `The format '${org}/${suffix}' requires a project to build the full issue ID.`,
      `Use: ${appendCommandArguments(`${commandBase} ${command} ${org}/<project>-${suffix}`, trailingArgs)}`,
    ],
  );
}

/**
 * Map magic selectors to Sentry issue list sort parameters.
 *
 * `@latest` → `"date"` (most recent `lastSeen` timestamp)
 * `@most_frequent` → `"freq"` (highest event frequency)
 */
const SELECTOR_SORT_MAP: Record<IssueSelector, IssueSort> = {
  "@latest": "date",
  "@most_frequent": "freq",
};

/**
 * Human-readable labels for selectors (used in error messages).
 */
const SELECTOR_LABELS: Record<IssueSelector, string> = {
  "@latest": "most recent",
  "@most_frequent": "most frequent",
};

/**
 * Resolve a magic `@` selector to the top matching issue.
 *
 * Fetches the issue list sorted by the selector's criteria and returns
 * the first result. Requires organization context (explicit or auto-detected).
 *
 * @param selector - The magic selector (e.g., `@latest`, `@most_frequent`)
 * @param explicitOrg - Optional explicit org slug from `org/@selector` format
 * @param cwd - Current working directory for context resolution
 * @param commandContext - Command-specific recovery text
 * @returns The resolved issue with org context
 * @throws {ContextError} When organization cannot be resolved
 * @throws {ResolutionError} When no issues match the selector
 */
async function resolveSelector(
  selector: IssueSelector,
  explicitOrg: string | undefined,
  cwd: string,
  commandContext: IssueCommandContext,
): Promise<StrictResolvedIssue> {
  const { commandHint } = commandContext;
  // Resolve org: explicit from `org/@latest` or auto-detected from DSN/defaults
  let orgSlug: string;
  if (explicitOrg) {
    orgSlug = await resolveEffectiveOrg(explicitOrg);
  } else {
    const resolved = await resolveOrg({ cwd });
    if (!resolved) {
      throw new ContextError("Organization", commandHint);
    }
    orgSlug = resolved.org;
  }

  const issue = await findSelectorIssue(selector, orgSlug);
  return { org: orgSlug, issue };
}

/**
 * The top unresolved issue a magic `@` selector picks in an organization,
 * or in one of its projects.
 *
 * @param selector - The magic selector (e.g., `@latest`, `@most_frequent`)
 * @param org - Organization slug
 * @param project - Project slug to look in, selected by its numeric ID
 *   (a `project:<slug>` filter misses projects that are not actively
 *   selected, #1317); omit for the whole organization
 * @throws {ResolutionError} When no unresolved issue matches, or the
 *   project does not exist
 */
export async function findSelectorIssue(
  selector: IssueSelector,
  org: string,
  project?: string,
): Promise<SentryIssue> {
  // A Local session has no numeric ID to select it by.
  const local = isLocalOrg(org);
  const projects =
    project && !local
      ? await resolveProjectIdsInOrg(org, [project])
      : undefined;

  // Fetch just the top issue with the appropriate sort.
  // Collapse all non-essential fields since we only need the issue identity.
  const slug = local && project ? project : "";
  const { data: issues } = await listIssuesPaginated(org, slug, {
    sort: SELECTOR_SORT_MAP[selector],
    perPage: 1,
    query: "is:unresolved",
    projects,
    collapse: ISSUE_DETAIL_COLLAPSE,
  });

  const issue = issues[0];
  if (!issue && local) {
    throw new ResolutionError(
      `Selector '${selector}'`,
      `found no errors in ${project ? `session '${project}'` : "the newest session"}`,
      sentry`issue list ${LOCAL_ORG}/<session>`,
      [],
    );
  }
  if (!issue) {
    throw new ResolutionError(
      `Selector '${selector}'`,
      "no unresolved issues found",
      sentry`issue list ${org}/${project ?? ""} -q "is:resolved"`,
      [
        `The ${SELECTOR_LABELS[selector]} issue selector only matches unresolved issues.`,
      ],
    );
  }
  return issue;
}

/**
 * How many issues a search fetches: enough to tell one match from several,
 * and to list a few of them
 */
const SEARCH_CANDIDATES = 5;

/**
 * Resolve search text (an argument with spaces, which no identifier has) to
 * the one issue it matches in the auto-detected org. The org's issue search
 * takes free text, which matches issue titles and messages; it also looks up
 * an event ID or short ID that is the whole query.
 *
 * @throws {ResolutionError} When no issue or several match, listing them and
 *   pointing at `sentry issue list --query`
 */
async function resolveIssueSearch(
  query: string,
  cwd: string,
  commandContext: IssueCommandContext,
): Promise<StrictResolvedIssue> {
  const { command, commandBase, commandHint, trailingArgs } = commandContext;
  const resolved = await resolveOrg({ cwd });
  if (!resolved) {
    throw new ContextError("Organization", commandHint);
  }
  const { org } = resolved;
  const { data: issues, nextCursor } = await listIssuesPaginated(org, "", {
    query,
    perPage: SEARCH_CANDIDATES,
    collapse: ISSUE_DETAIL_COLLAPSE,
  });
  const [issue] = issues;
  if (issue && issues.length === 1) {
    return { org, issue };
  }

  // In a project scope, the transport filters the search to that project.
  const scopeProject = getTargetScope()?.project;
  const searched = scopeProject ? `${org}/${scopeProject}` : org;
  const listCommand = sentry`issue list ${org}/${scopeProject ?? ""} --query ${shellQuote(query)}`;
  if (!issue) {
    throw new ResolutionError(
      `Search ${shellQuote(query)}`,
      `matched no issues in '${searched}'`,
      listCommand,
      ["Pass an issue ID or short ID instead, e.g. CLI-G or 123456789"],
    );
  }
  const count = nextCursor ? `${issues.length}+` : String(issues.length);
  throw new ResolutionError(
    `Search ${shellQuote(query)}`,
    `matched ${count} issues in '${searched}'`,
    listCommand,
    issues.map(
      (candidate) =>
        `${appendCommandArguments(`${commandBase} ${command} ${org}/${candidate.shortId}`, trailingArgs)}  (${candidate.title})`,
    ),
  );
}

/**
 * Resolve a share URL to a full issue via two-step lookup:
 * 1. Call public share API to get numeric group ID
 * 2. Fetch full issue details via authenticated API
 *
 * Both requests require organization context, taken from the share URL
 * or the usual defaults and DSN resolution.
 *
 * @param share - Share URL components, including optional organization context
 * @param cwd - Current working directory for context resolution
 * @param commandHint - Recovery command when organization context is missing
 */
async function resolveShareIssue(
  share: Extract<ParsedIssueArg, { type: "share" }>,
  cwd: string,
  commandHint: string,
): Promise<StrictResolvedIssue> {
  const { shareId, org, baseUrl } = share;
  const resolvedOrg = org
    ? await resolveEffectiveOrg(org)
    : (await resolveOrg({ cwd }))?.org;
  if (!resolvedOrg) {
    throw new ContextError("Organization", commandHint);
  }

  const shared = await getSharedIssue(baseUrl, resolvedOrg, shareId);
  const issue = await getIssueInOrg(resolvedOrg, shared.id, {
    collapse: ISSUE_DETAIL_COLLAPSE,
  });
  return { org: resolvedOrg, issue };
}

/**
 * Options for resolving an issue ID.
 */
export type ResolveIssueOptions = {
  /**
   * The issue argument: parsed by the command's positional, or as typed (it
   * is parsed here then)
   */
  issueArg: string | IssueArgument;
  /** Current working directory for context resolution */
  cwd: string;
  /** Command name for error messages (e.g., "view", "explain") */
  command: string;
  /** Base command prefix for error hints (default: "sentry issue") */
  commandBase?: string;
  /** Remaining positional arguments and flags to preserve in retry commands. */
  trailingArgs?: readonly string[];
};

/**
 * Result of {@link fetchIssueByNumericId}.
 *
 * `fromCache` is true when `org` came from a still-valid issue-id → org
 * cache entry, so the caller doesn't rewrite it.
 */
type FetchIssueByNumericIdResult = {
  org: string;
  issue: SentryIssue;
  fromCache: boolean;
};

/**
 * Search the user's organizations for a numeric issue, skipping `skipOrg`
 * (an org already known not to have it).
 *
 * @throws {ApiError} 404 when no organization returns the issue
 */
async function searchOrgsForIssue(
  id: string,
  skipOrg?: string,
): Promise<{ org: string; issue: SentryIssue }> {
  const orgs = await listOrganizations();
  const found = await findIssueInOrgs(
    orgs.map((org) => org.slug).filter((slug) => slug !== skipOrg),
    id,
    { collapse: ISSUE_DETAIL_COLLAPSE },
  );
  if (!found) {
    throw new ApiError(`Issue ${id} not found`, 404);
  }
  return found;
}

/**
 * Fetch an issue by numeric ID through org-scoped endpoints. Uses the
 * explicit or cached org when there is one; otherwise, or when the cached
 * org 404s (stale mapping, which is evicted), searches the user's orgs.
 *
 * Extracted from {@link resolveNumericIssue} to keep its cognitive
 * complexity below the project's lint threshold.
 */
async function fetchIssueByNumericId(
  id: string,
  explicitOrg: string | undefined,
  cachedOrg: string | null | undefined,
): Promise<FetchIssueByNumericIdResult> {
  if (explicitOrg) {
    const issue = await getIssueInOrg(explicitOrg, id, {
      collapse: ISSUE_DETAIL_COLLAPSE,
    });
    return { org: explicitOrg, issue, fromCache: false };
  }
  if (cachedOrg) {
    try {
      const issue = await getIssueInOrg(cachedOrg, id, {
        collapse: ISSUE_DETAIL_COLLAPSE,
      });
      return { org: cachedOrg, issue, fromCache: true };
    } catch (orgErr) {
      if (orgErr instanceof ApiError && orgErr.status === 404) {
        // Stale mapping (issue moved / deleted / access revoked).
        clearCachedIssueOrg(id);
        return {
          ...(await searchOrgsForIssue(id, cachedOrg)),
          fromCache: false,
        };
      }
      throw orgErr;
    }
  }
  return { ...(await searchOrgsForIssue(id)), fromCache: false };
}

/**
 * Resolve a bare numeric issue ID.
 *
 * Uses the org from the working directory (DSN / env vars / config
 * defaults) or from the issue-id → org cache populated on previous runs;
 * without either, searches the user's organizations. Every request is
 * org-scoped: the unscoped `GET /issues/{id}/` is deprecated and browns out.
 *
 * Caching: after a search finds the owning org, records the numeric-id →
 * org mapping so future runs make a single org-scoped request. This
 * addresses the `sentry.issue.view` "Consecutive HTTP" fan-out pattern for
 * bare numeric IDs (Pattern D in the Sentry issue triage).
 */
async function resolveNumericIssue(
  id: string,
  cwd: string,
  commandContext: IssueCommandContext,
): Promise<StrictResolvedIssue> {
  const { command, commandBase, trailingArgs } = commandContext;
  const resolvedOrg = await resolveOrg({ cwd });
  // Prefer explicit context over the cache — `resolveOrg()` already factors
  // in env vars and config defaults that may point at a different org.
  const cachedOrg = resolvedOrg ? null : getCachedIssueOrg(id);
  try {
    const { org, issue, fromCache } = await fetchIssueByNumericId(
      id,
      resolvedOrg?.org,
      cachedOrg,
    );
    if (!(resolvedOrg || fromCache)) {
      // Best-effort — a broken/read-only DB must not fail a successful lookup.
      try {
        setCachedIssueOrg(id, org);
      } catch (cacheErr) {
        log.debug(
          `Failed to cache issue-org mapping for ${id}: ${String(cacheErr)}`,
        );
      }
    }
    return { org, issue };
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      // Improve on the generic "Issue not found" message by including the ID
      // and suggesting the short-ID format, since users often confuse numeric
      // group IDs with short-ID suffixes. When org context is available, use
      // the real org slug instead of <org> placeholder (CLI-BT, 18 users).
      //
      // Skip `cachedOrg` here: it 404'd and was evicted, so suggesting the
      // old slug in the hint would mislead the user. Only explicit
      // `resolvedOrg` is worth preserving.
      const orgHint = resolvedOrg?.org ?? "<org>";
      const hint = appendCommandArguments(
        `${commandBase} ${command} ${orgHint}/${id}`,
        trailingArgs,
      );
      throw new ResolutionError(`Issue ${id}`, "not found", hint, [
        `No issue with numeric ID ${id} found — you may not have access, or it may have been deleted.`,
        `If this is a short ID suffix, try: ${appendCommandArguments(`${commandBase} ${command} <project>-${id}`, trailingArgs)}`,
      ]);
    }
    throw err;
  }
}

/** The error for an issue argument on `@local` that names none. */
function localIssueNotFound(argument: string): ResolutionError {
  return new ResolutionError(
    `Issue '${argument}'`,
    "not found in Sentry Local",
    sentry`issue list ${LOCAL_ORG}/<session>`,
    [
      `Name an issue by the ID in that list, or the newest session's latest one: ${LOCAL_ORG}/@latest`,
    ],
  );
}

/** An issue argument, parsed unless the command's positional parsed it. */
function issueArgumentOf(issueArg: string | IssueArgument): IssueArgument {
  return typeof issueArg === "string" ? parseIssueArgument(issueArg) : issueArg;
}

/**
 * Resolve an issue ID to organization slug and full issue object.
 *
 * Supports all issue ID formats (parsed by parseIssueArgument in issue-arguments.ts):
 * - selector: "@latest", "sentry/@most_frequent" → top issue by criteria
 * - explicit: "sentry/cli-G" → org + project + suffix
 * - explicit-org-suffix: "sentry/G" → org + suffix (needs DSN for project)
 * - explicit-org-numeric: "sentry/123456789" → org + numeric ID
 * - project-search: "cli-G" → search for project across orgs
 * - suffix-only: "G" (requires DSN context)
 * - numeric: "123456789" (direct fetch, no org)
 * - search: "login timeout" (the one issue the text matches)
 *
 * @param options - Resolution options
 * @returns Object with org slug and full issue
 * @throws {ContextError} When required context (org) is missing
 * @throws {ResolutionError} When an issue or project could not be found or resolved
 */
export async function resolveIssue(
  options: ResolveIssueOptions,
): Promise<ResolvedIssueResult> {
  const { cwd, command, commandBase, trailingArgs = [] } = options;
  const effectiveCommandBase = commandBase ?? sentry`issue`;
  const { text, parsed, baseUrl } = issueArgumentOf(options.issueArg);
  if (baseUrl) {
    applySentryUrlContext(baseUrl);
  }
  const commandHint = buildCommandHint(
    command,
    text,
    effectiveCommandBase,
    trailingArgs,
  );
  const commandContext: IssueCommandContext = {
    command,
    commandBase: effectiveCommandBase,
    commandHint,
    trailingArgs,
  };

  if (
    (parsed.type === "explicit" || parsed.type === "explicit-org-suffix") &&
    isLocalOrg(parsed.org)
  ) {
    throw localIssueNotFound(text);
  }

  let result: ResolvedIssueResult;

  switch (parsed.type) {
    case "numeric":
      result = await resolveNumericIssue(parsed.id, cwd, commandContext);
      break;

    case "explicit": {
      // Full context: org + project + suffix
      const org = await resolveEffectiveOrg(parsed.org);
      const fullShortId = expandToFullShortId(parsed.suffix, parsed.project);
      const issue = await getIssueByShortId(org, fullShortId, {
        collapse: ISSUE_DETAIL_COLLAPSE,
      });
      result = { org, issue };
      break;
    }

    case "explicit-org-numeric": {
      // Org + numeric ID — use org-scoped endpoint for proper region routing.
      const org = await resolveEffectiveOrg(parsed.org);
      try {
        const issue = await getIssueInOrg(org, parsed.numericId, {
          collapse: ISSUE_DETAIL_COLLAPSE,
        });
        result = { org, issue };
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
          if (isLocalOrg(org)) {
            throw localIssueNotFound(text);
          }
          throw new ResolutionError(
            `Issue ${parsed.numericId}`,
            "not found",
            commandHint,
            [
              `No issue with numeric ID ${parsed.numericId} found in org '${org}' — you may not have access, or it may have been deleted.`,
              `If this is a short ID suffix, try: ${appendCommandArguments(`${effectiveCommandBase} ${command} <project>-${parsed.numericId}`, trailingArgs)}`,
            ],
          );
        }
        throw err;
      }
      break;
    }

    case "explicit-org-suffix": {
      // Org + suffix only - ambiguous without project, always errors
      const org = await resolveEffectiveOrg(parsed.org);
      result = resolveExplicitOrgSuffix(org, parsed.suffix, commandContext);
      break;
    }

    case "project-search":
      // Project slug + suffix - search across orgs
      result = await resolveProjectSearch(
        parsed.projectSlug,
        parsed.suffix,
        cwd,
        commandContext,
      );
      break;

    case "suffix-only":
      // Just suffix - need DSN for org and project
      result = await resolveSuffixOnly(parsed.suffix, cwd, commandHint);
      break;

    case "selector":
      // Magic @ selector - fetch top issue by sort criteria
      result = await resolveSelector(
        parsed.selector,
        parsed.org,
        cwd,
        commandContext,
      );
      break;

    case "share":
      // Share URL — resolve via public share API, then authenticated fetch
      result = await resolveShareIssue(parsed, cwd, commandHint);
      break;

    case "search":
      // Text, not an identifier: the issue it alone matches
      result = await resolveIssueSearch(parsed.query, cwd, commandContext);
      break;

    default: {
      // Exhaustive check - this should never be reached
      const _exhaustive: never = parsed;
      throw new Error(
        `Unexpected issue arg type: ${JSON.stringify(_exhaustive)}`,
      );
    }
  }

  // Set telemetry context from the resolved result
  if (result.org) {
    setOrgProjectContext(
      [result.org],
      result.issue.project?.slug ? [result.issue.project.slug] : [],
    );
  }

  return result;
}

/**
 * Resolve both organization slug and numeric issue ID.
 * Required for autofix endpoints that need both org and issue ID.
 *
 * @param options - Resolution options
 * @returns Object with org slug, numeric issue ID, and the issue's project ID when known
 */
export async function resolveOrgAndIssueId(
  options: ResolveIssueOptions,
): Promise<{ org: string; issueId: string; projectId?: string | undefined }> {
  const result = await resolveIssue(options);
  return {
    org: result.org,
    issueId: result.issue.id,
    projectId: result.issue.project?.id,
  };
}

type PollAutofixOptions = {
  /** Organization slug */
  orgSlug: string;
  /** Numeric issue ID */
  issueId: string;
  /** Whether to suppress progress output (JSON mode) */
  json: boolean;
  /** Polling interval in milliseconds (default: 1000) */
  pollIntervalMs?: number;
  /** Maximum time to wait in milliseconds (default: 360000 = 6 minutes) */
  timeoutMs?: number;
  /** Custom timeout error message */
  timeoutMessage?: string;
  /** Actionable hint appended to the TimeoutError (e.g., "Run the command again…").
   *  When omitted, defaults to a hint with the Sentry issue URL. */
  timeoutHint?: string;
  /** Stop polling when status is WAITING_FOR_USER_RESPONSE (default: false) */
  stopOnWaitingForUser?: boolean;
};

/**
 * `--instruction` for the Seer commands: extra guidance Seer appends to the
 * prompt of the step the command starts.
 */
export const SEER_INSTRUCTION_FLAG = {
  kind: "parsed",
  parse: parseText,
  brief: "Extra guidance for Seer, sent with the step this command starts",
  optional: true,
} as const;

type EnsureRootCauseOptions = {
  /** Organization slug */
  org: string;
  /** Numeric issue ID */
  issueId: string;
  /** Whether to suppress progress output (JSON mode) */
  json: boolean;
  /** Force new analysis even if one exists */
  force?: boolean;
  /** Extra guidance for a new analysis; an existing one is kept as it is */
  instruction?: string | undefined;
};

/**
 * Ensure root cause analysis exists for an issue.
 *
 * If no analysis exists (or force is true), triggers a new analysis, with
 * the instruction when one is given. An instruction cannot change an
 * existing analysis, so keeping one logs a warning.
 * If analysis is in progress, waits for it to complete.
 * If analysis failed (ERROR status), retries automatically.
 *
 * @param options - Configuration options
 * @returns The completed autofix state with root causes
 * @throws {SeerError} When the run stopped because the org ran out of Seer credits
 */
export async function ensureRootCauseAnalysis(
  options: EnsureRootCauseOptions,
): Promise<AutofixState> {
  const { org, issueId, json, force = false, instruction } = options;

  // 1. Check for existing analysis (skip if --force)
  let state = force ? null : await getAutofixState(org, issueId);

  // Handle error status - we will retry the analysis
  if (state?.status === "ERROR") {
    if (!json) {
      log.info("Previous analysis failed, retrying...");
    }
    state = null;
  }

  // 2. Trigger new analysis if none exists or forced
  if (!state) {
    if (!json) {
      const prefix = force ? "Forcing fresh" : "Starting";
      log.info(`${prefix} root cause analysis, it can take several minutes...`);
    }
    await triggerRootCauseAnalysis(org, issueId, instruction);
  } else if (instruction) {
    log.warn(
      "Kept the existing root cause analysis, so --instruction was not sent. Pass --force to start a new analysis with it.",
    );
  }

  // 3. Poll until complete (if not already completed)
  if (
    !state ||
    (state.status !== "COMPLETED" &&
      state.status !== "WAITING_FOR_USER_RESPONSE")
  ) {
    state = await pollAutofixState({
      orgSlug: org,
      issueId,
      json,
      stopOnWaitingForUser: true,
    });
  }

  if (state.status === "ERROR" && state.failure_reason === "out_of_credits") {
    throw new SeerError("out_of_credits", org);
  }

  return state;
}

/**
 * Check if polling should stop based on current state.
 *
 * Terminal statuses (COMPLETED, ERROR, CANCELLED) always stop polling.
 * When `stopOnWaitingForUser` is true, also stops on interactive statuses:
 * - `WAITING_FOR_USER_RESPONSE` — root cause analysis needs user input
 * - `NEED_MORE_INFORMATION` — solution step completed, awaiting user decision
 *
 * @param state - Current autofix state
 * @param stopOnWaitingForUser - Whether to stop on interactive statuses
 * @returns True if polling should stop
 */
function shouldStopPolling(
  state: AutofixState,
  stopOnWaitingForUser: boolean,
): boolean {
  if (isTerminalStatus(state.status)) {
    return true;
  }
  if (
    stopOnWaitingForUser &&
    isSingleRun(state) &&
    extractRootCauses(state).length > 0
  ) {
    return true;
  }
  if (
    stopOnWaitingForUser &&
    (state.status === "WAITING_FOR_USER_RESPONSE" ||
      state.status === "NEED_MORE_INFORMATION")
  ) {
    return true;
  }
  return false;
}

/**
 * Poll autofix state until completion or timeout.
 * Uses the generic poll utility with autofix-specific configuration.
 *
 * @param options - Polling configuration
 * @returns Final autofix state
 * @throws {Error} On timeout
 */
export async function pollAutofixState(
  options: PollAutofixOptions,
): Promise<AutofixState> {
  const {
    orgSlug,
    issueId,
    json,
    pollIntervalMs,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    timeoutMessage = "Operation timed out after 6 minutes. Try again or check the issue in Sentry web UI.",
    timeoutHint,
    stopOnWaitingForUser = false,
  } = options;

  const issueUrl = buildIssueUrl(orgSlug, issueId);
  const hint =
    timeoutHint ??
    "The analysis may still complete in the background.\n" +
      `  View in Sentry: ${issueUrl}\n` +
      `  Or retry:       ${sentry`issue explain ${issueId}`}`;

  return await poll<AutofixState>({
    fetchState: () => getAutofixState(orgSlug, issueId),
    shouldStop: (state) => shouldStopPolling(state, stopOnWaitingForUser),
    getProgressMessage,
    json,
    pollIntervalMs,
    timeoutMs,
    timeoutMessage,
    timeoutHint: hint,
    initialMessage: "Waiting for analysis to start...",
  });
}
