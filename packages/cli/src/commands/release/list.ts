/**
 * sentry release list
 *
 * List releases in an organization with health/adoption metrics,
 * project scoping, environment filtering, and rich terminal styling.
 */

import { text } from "@sentry/toolkit-core/markdown";
import type { SentryContext } from "../../context.js";
import {
  type ListReleasesOptions,
  listProjectEnvironments,
  listReleasesForProject,
  listReleasesPaginated,
  RELEASE_HEALTH_PERIODS,
  type ReleaseHealthPeriod,
  type ReleaseSortValue,
} from "../../lib/api-client.js";
import { sentry } from "../../lib/app-identity.js";
import type { ParsedOrgProject } from "../../lib/arg-parsing.js";
import {
  choiceParser,
  parseEnvironmentList,
  textParser,
} from "../../lib/completion-target.js";
import { ApiError, ResolutionError, withAuthGuard } from "../../lib/errors.js";
import { colorTag } from "../../lib/formatters/markdown.js";
import { CommandOutput, listOrArrayOf } from "../../lib/formatters/output.js";
import { sparkline } from "../../lib/formatters/sparkline.js";
import { type Column, formatTable } from "../../lib/formatters/table.js";
import { formatRelativeTime } from "../../lib/formatters/time-utils.js";
import {
  appendSortHint,
  buildListCommand,
  buildListLimitFlag,
  LIST_BASE_ALIASES,
  LIST_ORG_TARGET_POSITIONAL,
} from "../../lib/list-command.js";
import { logger } from "../../lib/logger.js";
import {
  dispatchOrgScopedList,
  type HandlerContext,
  jsonTransformListResult,
  type ListResult,
  type OrgListConfig,
} from "../../lib/org-list.js";
import {
  type ResolvedTarget,
  resolveAllTargets,
  resolveOrgsForListing,
  toNumericId,
} from "../../lib/resolve-target.js";
import { sanitizeQuery } from "../../lib/search-query.js";
import { buildReleaseUrl } from "../../lib/sentry-web-urls.js";
import type { ListCommandTarget } from "../../lib/target-positional.js";
import { shellQuote } from "../../lib/utils.js";
import type { SentryRelease, WithOutputFields } from "../../types/index.js";
import { fmtCrashFree } from "./view.js";
import { ReleaseListItemSchema } from "../../generated/output-schemas/release.js";
import type { ReleaseListItemOutputFields } from "../../output-schemas/release.js";

const log = logger.withTag("release.list");

export const PAGINATION_KEY = "release-list";

type ReleaseWithOrg = WithOutputFields<
  SentryRelease,
  typeof ReleaseListItemOutputFields
>;

// ---------------------------------------------------------------------------
// Sort
// ---------------------------------------------------------------------------

const VALID_SORT_VALUES: ReleaseSortValue[] = [
  "date",
  "sessions",
  "users",
  "crash_free_sessions",
  "crash_free_users",
];

const SORT_ALIASES: Record<string, ReleaseSortValue> = {
  stable_sessions: "crash_free_sessions",
  stable_users: "crash_free_users",
  cfs: "crash_free_sessions",
  cfu: "crash_free_users",
};

const DEFAULT_SORT: ReleaseSortValue = "date";
const DEFAULT_PERIOD: ReleaseHealthPeriod = "14d";
const DEFAULT_STATUS = "open";

/** Release statuses `--status` filters by. */
const RELEASE_STATUSES = ["open", "archived"];

function parseSortFlag(value: string): ReleaseSortValue {
  if (VALID_SORT_VALUES.includes(value as ReleaseSortValue)) {
    return value as ReleaseSortValue;
  }
  const alias = SORT_ALIASES[value];
  if (alias) {
    return alias;
  }
  const allAccepted = [...VALID_SORT_VALUES, ...Object.keys(SORT_ALIASES)].join(
    ", ",
  );
  throw new Error(`Invalid sort value. Must be one of: ${allAccepted}`);
}

function parsePeriodFlag(value: string): ReleaseHealthPeriod {
  const period = RELEASE_HEALTH_PERIODS.find((p) => p === value);
  if (!period) {
    throw new Error(
      `Invalid period. Must be one of: ${RELEASE_HEALTH_PERIODS.join(", ")}`,
    );
  }
  return period;
}

// ---------------------------------------------------------------------------
// Health data helpers
// ---------------------------------------------------------------------------

/** Pick health data from the first project that has it. */
function getHealthData(release: SentryRelease) {
  return release.projects?.find((p) => p.healthData?.hasHealthData)?.healthData;
}

/** Extract session time-series from health stats `{ "<period>": [[ts, count], ...] }`. */
function extractSessionPoints(stats?: Record<string, unknown>): number[] {
  if (!stats) {
    return [];
  }
  const key = Object.keys(stats)[0];
  if (!key) {
    return [];
  }
  const buckets = stats[key];
  if (!Array.isArray(buckets)) {
    return [];
  }
  return buckets.map((b: unknown) =>
    Array.isArray(b) && b.length >= 2 ? Number(b[1]) || 0 : 0,
  );
}

// ---------------------------------------------------------------------------
// Cell formatters (rich styling, matching issue list patterns)
// ---------------------------------------------------------------------------

/**
 * Format the VERSION cell: bold version linked to Sentry release page.
 * Second line: muted "age | last-deploy-env".
 */
function formatVersionCell(r: ReleaseWithOrg): string {
  const version = text(r.shortVersion || r.version);
  const org = r.orgSlug || "";
  const linked = org
    ? `[**${version}**](${buildReleaseUrl(org, r.version)})`
    : `**${version}**`;
  const age = r.dateCreated ? formatRelativeTime(r.dateCreated) : "";
  const env = r.lastDeploy?.environment || "";
  const subtitle = [age, env].filter(Boolean).join(" | ");
  if (subtitle) {
    return `${linked}\n${colorTag("muted", subtitle)}`;
  }
  return linked;
}

/** Color adoption percentage: green ≥ 50%, yellow ≥ 10%, default otherwise. */
function formatAdoption(value: number | null | undefined): string {
  if (value === null || value === undefined) {
    return colorTag("muted", "—");
  }
  const text = `${value.toFixed(0)}%`;
  if (value >= 50) {
    return colorTag("green", text);
  }
  if (value >= 10) {
    return colorTag("yellow", text);
  }
  return text;
}

/** Session sparkline in muted color. */
function formatSessionSparkline(r: SentryRelease): string {
  const health = getHealthData(r);
  if (!health) {
    return "";
  }
  const points = extractSessionPoints(health.stats);
  if (points.length === 0) {
    return "";
  }
  return colorTag("muted", sparkline(points));
}

// ---------------------------------------------------------------------------
// Column definitions
// ---------------------------------------------------------------------------

/** Format the CRASHES cell: red when > 0, green when 0, muted dash when absent. */
function formatCrashes(r: ReleaseWithOrg): string {
  const h = getHealthData(r);
  const v = h?.sessionsCrashed;
  if (v === undefined) {
    return colorTag("muted", "—");
  }
  return v > 0 ? colorTag("red", String(v)) : colorTag("green", "0");
}

/** Build columns for the release table. Includes PROJECT when multi-project. */
function buildColumns(multiProject: boolean): Column<ReleaseWithOrg>[] {
  const cols: Column<ReleaseWithOrg>[] = [
    { header: "ORG", value: (r) => r.orgSlug || "" },
  ];
  if (multiProject) {
    cols.push({
      header: "PROJECT",
      value: (r) =>
        colorTag("muted", r.targetProject || r.projects?.[0]?.slug || ""),
    });
  }
  cols.push(
    {
      header: "VERSION",
      value: formatVersionCell,
      shrinkable: false,
    },
    {
      header: "ADOPTION",
      value: (r) => formatAdoption(getHealthData(r)?.adoption),
      align: "right",
    },
    {
      header: "SESSIONS",
      value: formatSessionSparkline,
    },
    {
      header: "CRASH-FREE",
      value: (r) => fmtCrashFree(getHealthData(r)?.crashFreeSessions),
      align: "right",
    },
    {
      header: "CRASHES",
      value: formatCrashes,
      align: "right",
    },
    {
      header: "NEW ISSUES",
      value: (r) => String(r.newGroups ?? 0),
      align: "right",
    },
  );
  return cols;
}

/** Default single-project columns. */
const RELEASE_COLUMNS = buildColumns(false);

/** Muted ANSI color for row separators (matches issue list). */
const MUTED_ANSI = "\x1b[38;2;137;130;148m";

// ---------------------------------------------------------------------------
// Config builder
// ---------------------------------------------------------------------------

/** Extra API options shared across listForOrg, listPaginated, and listForProject. */
type ExtraApiOptions = Pick<
  ListReleasesOptions,
  "query" | "sort" | "environment" | "summaryStatsPeriod" | "status"
>;

/** The search, filters, and sort to repeat in pagination hints. */
function formatHintArgs(extra: ExtraApiOptions): string | undefined {
  const parts: string[] = [];
  if (extra.query) {
    parts.push(shellQuote(extra.query));
  }
  appendSortHint(parts, extra.sort, DEFAULT_SORT);
  if (extra.environment?.length) {
    parts.push(`-e ${shellQuote(extra.environment.join(","))}`);
  }
  if (extra.summaryStatsPeriod !== DEFAULT_PERIOD) {
    parts.push(`--period ${extra.summaryStatsPeriod}`);
  }
  if (extra.status !== DEFAULT_STATUS) {
    parts.push(`--status ${extra.status}`);
  }
  return parts.join(" ") || undefined;
}

function buildReleaseListConfig(
  extra: ExtraApiOptions,
): OrgListConfig<SentryRelease, ReleaseWithOrg> {
  return {
    paginationKey: PAGINATION_KEY,
    entityPlural: "releases",
    commandPrefix: () => sentry`release list`,
    hintArgs: formatHintArgs(extra),
    listForOrg: async (org) => {
      const { data } = await listReleasesPaginated(org, {
        perPage: 100,
        health: true,
        ...extra,
      });
      return data;
    },
    listPaginated: (org, opts) =>
      listReleasesPaginated(org, { ...opts, health: true, ...extra }),
    listForProject: async (org, project) => {
      try {
        return await listReleasesForProject(org, project, {
          health: true,
          ...extra,
        });
      } catch (error) {
        if (!extra.query && error instanceof ApiError && error.status === 404) {
          // `<org>/1.2` is never a search, so point to the one that is
          throw new ResolutionError(
            `Project '${project}'`,
            `not found in organization '${org}'`,
            sentry`project list ${org}/`,
            [
              `To search versions: ${sentry`release list ${org}/ ${shellQuote(project)}`}`,
            ],
          );
        }
        throw error;
      }
    },
    withOrg: (release, orgSlug) => ({ ...release, orgSlug }),
    displayTable: (releases: ReleaseWithOrg[]) =>
      formatTable(releases, RELEASE_COLUMNS, { rowSeparator: MUTED_ANSI }),
  };
}

// ---------------------------------------------------------------------------
// Human formatter
// ---------------------------------------------------------------------------

function formatListHuman(result: ListResult<ReleaseWithOrg>): string {
  const parts: string[] = [];

  if (result.items.length === 0) {
    if (result.hint) {
      parts.push(result.hint);
    }
    return parts.join("\n");
  }

  // Detect multi-project from items and use appropriate columns
  const projects = new Set(result.items.map((r) => r.targetProject || ""));
  const isMulti = projects.size > 1 && !projects.has("");
  const columns = isMulti ? buildColumns(true) : RELEASE_COLUMNS;

  parts.push(formatTable(result.items, columns, { rowSeparator: MUTED_ANSI }));

  if (result.header) {
    parts.push(`\n${result.header}`);
  }

  return parts.join("");
}

// ---------------------------------------------------------------------------
// Auto-detect override: resolve DSN → project-scoped listing
// ---------------------------------------------------------------------------

/** Matches DSN source paths in primary app directories. */
const PRIMARY_SOURCE_RE = /^(src|lib|app)\//;
/** Matches .env and .env.local files. */
const ENV_FILE_RE = /\.(env|env\.local)$/;

/**
 * Rank a detected target for primary-project selection.
 *
 * Lower score = higher priority. Prefers DSNs found in application source
 * (`src/`, `lib/`, `app/`) over ancillary paths (`docs/`, `test/`, `scripts/`).
 */
function targetPriority(t: ResolvedTarget): number {
  const from = t.detectedFrom?.toLowerCase() ?? "";
  // Primary source directories — most likely the "real" project
  if (PRIMARY_SOURCE_RE.test(from) || ENV_FILE_RE.test(from)) {
    return 0;
  }
  // Config files at project root
  if (!from.includes("/")) {
    return 1;
  }
  // Everything else (docs/, test/, scripts/, etc.)
  return 2;
}

/** Deduplicate and rank targets, best candidate first. */
function deduplicateTargets(targets: ResolvedTarget[]): ResolvedTarget[] {
  const seen = new Set<string>();
  const result: ResolvedTarget[] = [];
  for (const t of targets) {
    const key = `${t.org}/${t.project}`;
    if (!seen.has(key)) {
      seen.add(key);
      result.push(t);
    }
  }
  return result.sort((a, b) => targetPriority(a) - targetPriority(b));
}

/**
 * Resolve a project slug to a numeric ID array for the API query param.
 * Returns a non-empty array on success, or an empty array when the project
 * cannot be resolved (error or unexpected ID shape). The caller must
 * short-circuit on an empty result to avoid unscoped org-wide queries.
 */
async function resolveProjectIds(
  org: string,
  project: string,
): Promise<number[]> {
  try {
    const { getProject } = await import("../../lib/api-client.js");
    const info = await getProject(org, project);
    const id = toNumericId(info.id);
    if (!id) {
      log.debug(
        `Project ${org}/${project} returned non-numeric ID: ${info.id}`,
      );
      return [];
    }
    return [id];
  } catch (error) {
    log.debug(`Failed to resolve project ID for ${org}/${project}`, error);
    return [];
  }
}

/**
 * Fetch releases for a single target, scoped by project ID.
 * Tags each release with orgSlug and targetProject for labeling.
 * Returns an empty array when project ID resolution fails to avoid
 * returning unscoped org-wide releases mislabeled as the target project.
 */
async function fetchReleasesForTarget(
  t: ResolvedTarget,
  extra: ExtraApiOptions,
  perPage: number,
): Promise<ReleaseWithOrg[]> {
  const ids = t.projectId
    ? [t.projectId]
    : await resolveProjectIds(t.org, t.project);
  if (ids.length === 0) {
    return [];
  }
  const { data } = await listReleasesPaginated(t.org, {
    perPage,
    health: true,
    project: ids,
    ...extra,
  });
  return data.map((r) => ({ ...r, orgSlug: t.org, targetProject: t.project }));
}

/**
 * Build a comparator for client-side merge-sort of multi-project results.
 *
 * The API already returns per-project results in the requested sort order,
 * so this mirrors the same ordering for the cross-project merge: newest or
 * highest first, except crash-free rates, where the lowest come first.
 */
function buildMergeSorter(
  sort: ReleaseSortValue,
): (a: ReleaseWithOrg, b: ReleaseWithOrg) => number {
  return (a, b) => {
    const diff = getSortValue(b, sort) - getSortValue(a, sort);
    if (diff !== 0) {
      return diff;
    }
    // Tiebreak by dateCreated descending
    const da = a.dateCreated ? new Date(a.dateCreated).getTime() : 0;
    const db = b.dateCreated ? new Date(b.dateCreated).getTime() : 0;
    return db - da;
  };
}

/** Crash rate in percent, or -1 without health data so those sort last. */
function crashRate(crashFree: number | null | undefined): number {
  return crashFree === null || crashFree === undefined ? -1 : 100 - crashFree;
}

/** Extract the numeric value used for sorting from a release, highest first. */
function getSortValue(r: ReleaseWithOrg, sort: ReleaseSortValue): number {
  const h = getHealthData(r);
  switch (sort) {
    case "date":
      return r.dateCreated ? new Date(r.dateCreated).getTime() : 0;
    case "sessions":
      return h?.totalSessions ?? 0;
    case "users":
      return h?.totalUsers ?? 0;
    case "crash_free_sessions":
      return crashRate(h?.crashFreeSessions);
    case "crash_free_users":
      return crashRate(h?.crashFreeUsers);
    default:
      return r.dateCreated ? new Date(r.dateCreated).getTime() : 0;
  }
}

/**
 * Trim merged results to `limit`, guaranteeing at least one release per
 * project appears — so no project is invisible in the output.
 * Follows the same pattern as `trimWithProjectGuarantee` in issue list.
 */
function trimWithProjectGuarantee(
  items: ReleaseWithOrg[],
  limit: number,
  comparator: (a: ReleaseWithOrg, b: ReleaseWithOrg) => number,
): ReleaseWithOrg[] {
  if (items.length <= limit) {
    return items;
  }
  const seenProjects = new Set<string>();
  const guaranteed: ReleaseWithOrg[] = [];
  const rest: ReleaseWithOrg[] = [];
  // First pass: pick one representative per project
  for (const item of items) {
    const key = item.targetProject || item.orgSlug || "";
    if (seenProjects.has(key)) {
      rest.push(item);
    } else {
      seenProjects.add(key);
      guaranteed.push(item);
    }
  }
  // If guaranteed alone fills the limit, no room for extras
  if (guaranteed.length >= limit) {
    return guaranteed.slice(0, limit);
  }
  // Fill remaining slots from rest (already in sorted order)
  const filler = rest.slice(0, limit - guaranteed.length);
  // Merge and re-sort to maintain date order
  return [...guaranteed, ...filler].sort(comparator);
}

/**
 * Custom auto-detect handler: resolves DSN/config to org+project targets,
 * fetches releases from ALL detected projects in parallel, merges with
 * client-side sort by dateCreated, and shows a PROJECT column when
 * multiple projects contribute results.
 *
 * Follows the issue list pattern: fetch all, sort, trim with project
 * guarantee (at least 1 release per project in output).
 *
 * Without a search, auto-defaults to `production` or `prod` if the primary
 * project has that environment.
 *
 * A search without a detected project covers the detected org.
 */
async function handleAutoDetectWithProject(
  extra: ExtraApiOptions,
  ctx: HandlerContext<"auto-detect">,
): Promise<ListResult<ReleaseWithOrg>> {
  const { cwd, flags } = ctx;
  const resolved = await resolveAllTargets({ cwd });
  const unique = deduplicateTargets(resolved.targets);

  if (unique.length === 0) {
    const org = extra.query
      ? (await resolveOrgsForListing(undefined, cwd)).orgs[0]
      : undefined;
    if (org) {
      return await dispatchOrgScopedList({
        config: buildReleaseListConfig(extra),
        cwd,
        flags,
        parsed: { type: "org-all", org },
      });
    }
    return {
      items: [],
      hint: `No project detected. Specify a target: ${sentry`release list <org>/<project>`}`,
    };
  }

  // Smart env default from primary (highest-ranked) target
  const effectiveExtra = await applySmartEnvDefault(extra, unique[0]);
  const isMultiProject = unique.length > 1;

  // Fetch from ALL targets in parallel, each scoped by project ID
  const perTarget = Math.min(Math.ceil(flags.limit / unique.length), 100);
  const results = await Promise.all(
    unique.map((t) => fetchReleasesForTarget(t, effectiveExtra, perTarget)),
  );
  const merged = results.flat();

  // Client-side sort matching the --sort flag, then trim with project guarantee
  const comparator = buildMergeSorter(effectiveExtra.sort ?? "date");
  merged.sort(comparator);
  const limited = isMultiProject
    ? trimWithProjectGuarantee(merged, flags.limit, comparator)
    : merged.slice(0, flags.limit);

  const hintParts: string[] = [];
  if (limited.length === 0) {
    const names = unique.map((t) => `${t.org}/${t.project}`).join(", ");
    hintParts.push(`No releases found for ${names}.`);
  }
  if (resolved.footer) {
    hintParts.push(resolved.footer);
  }
  if (effectiveExtra.environment && !extra.environment) {
    hintParts.push(formatDefaultEnvironmentHint(effectiveExtra.environment));
  }

  return {
    items: limited,
    hint: hintParts.length > 0 ? hintParts.join("\n") : undefined,
  };
}

/**
 * Search versions for `release list <word>` when no project has that name.
 *
 * @returns `undefined` when no release matches or the search fails, so the
 *   missing project is reported instead
 * @throws {ApiError} When Sentry rejects the search syntax
 */
async function searchReleases(
  word: string,
  extra: ExtraApiOptions,
  ctx: Pick<HandlerContext, "cwd" | "flags">,
): Promise<ListResult<ReleaseWithOrg> | undefined> {
  const query = sanitizeQuery(word);
  const found = await withAuthGuard(() =>
    handleAutoDetectWithProject(
      { ...extra, query },
      { ...ctx, parsed: { type: "auto-detect" } },
    ),
  );
  if (!found.ok) {
    if (found.error instanceof ApiError && found.error.status === 400) {
      throw found.error;
    }
    log.debug(`Failed to search releases for '${word}'`, found.error);
    return;
  }
  const { value } = found;
  if (value.items.length === 0) {
    return;
  }
  const note = `No project '${word}'. Showing matching releases instead.`;
  return {
    ...value,
    header: value.header ? `${note}\n${value.header}` : note,
  };
}

/**
 * Apply smart production env default from a resolved target.
 *
 * A search skips it: the release it names may never have reached production.
 */
async function applySmartEnvDefault(
  extra: ExtraApiOptions,
  primary?: ResolvedTarget,
): Promise<ExtraApiOptions> {
  if (extra.environment || extra.query || !primary) {
    return extra;
  }
  const env = await resolveDefaultEnvironment(primary.org, primary.project);
  return env ? { ...extra, environment: env } : extra;
}

/**
 * Apply smart production env default from the parsed target argument.
 *
 * For explicit targets (`org/project`), resolves the environment immediately.
 * For auto-detect, the override handler applies its own default.
 * For org-all and project-search, skipped (no reliable project to check), as
 * for a search (see {@link applySmartEnvDefault}).
 */
async function resolveEnvForParsedTarget(
  extra: ExtraApiOptions,
  parsed: ParsedOrgProject,
): Promise<ExtraApiOptions> {
  if (extra.environment || extra.query) {
    return extra;
  }
  if (parsed.type === "explicit") {
    const env = await resolveDefaultEnvironment(parsed.org, parsed.project);
    return env ? { ...extra, environment: env } : extra;
  }
  return extra;
}

// ---------------------------------------------------------------------------
// Flags
// ---------------------------------------------------------------------------

/** Known production environment names to auto-detect as default. */
const PRODUCTION_ENV_NAMES = ["production", "prod"];

/** Say which environment was picked by default, and how to pick another. */
function formatDefaultEnvironmentHint(environment: readonly string[]): string {
  return `Environment: ${environment.join(", ")} (to change it, add a search such as 'environment:staging')`;
}

/**
 * Resolve the default environment for a project.
 *
 * Checks if `production` or `prod` exists and defaults to it — matching the
 * Sentry web UI's default behavior of showing production releases.
 *
 * Returns `undefined` (all environments) if no production env is found.
 */
async function resolveDefaultEnvironment(
  org: string,
  project: string,
): Promise<string[] | undefined> {
  try {
    const envs = await listProjectEnvironments(org, project);
    const names = envs.map((e) => e.name);
    for (const candidate of PRODUCTION_ENV_NAMES) {
      if (names.includes(candidate)) {
        return [candidate];
      }
    }
  } catch (error) {
    log.debug(`Failed to list environments for ${org}/${project}`, error);
  }
  return;
}

type ListFlags = {
  readonly limit: number;
  readonly sort: ReleaseSortValue;
  /** Deprecated: the filter now goes in the search, `environment:<name>`. */
  readonly environment?: readonly string[];
  readonly period: ReleaseHealthPeriod;
  readonly status: string;
  readonly json: boolean;
  readonly cursor?: string;
  readonly fresh: boolean;
  readonly fields?: string[];
};

// ---------------------------------------------------------------------------
// Command
// ---------------------------------------------------------------------------

export const listCommand = buildListCommand("release", {
  docs: {
    brief: "List releases with adoption and health metrics",
    fullDescription:
      "List releases in an organization with adoption and crash-free metrics.\n\n" +
      "When run from a project directory (DSN auto-detection or explicit\n" +
      "<org>/<project> target), shows only releases for that project.\n\n" +
      "Sort options:\n" +
      "  date                 # by creation date (default)\n" +
      "  sessions             # by total sessions\n" +
      "  users                # by total users\n" +
      "  crash_free_sessions  # by crash-free session rate, worst first (aliases: stable_sessions, cfs)\n" +
      "  crash_free_users     # by crash-free user rate, worst first (aliases: stable_users, cfu)\n\n" +
      "--period sets the time range of the sessions, crash-free rate, and crashes.\n" +
      "It doesn't filter releases by age. Adoption always covers the last 24 hours.\n\n" +
      "Alias: `sentry releases` → `sentry release list`",
    examples: [
      {
        description: "List releases (project auto-detected)",
        run: "release list",
      },
      {
        description: "List all releases in an organization",
        run: "release list my-org/",
      },
      {
        description: "List releases for one project",
        run: "release list my-org/my-project",
      },
      {
        description: "Find releases by part of their version",
        run: "release list my-org/ 1.2",
      },
      {
        description: "Find releases from a version up",
        run: "release list my-org/my-project 'release.version:>=2.0.0'",
      },
      {
        description: "Find releases created in the last 30 days",
        run: "release list my-org/ 'release.created:-30d'",
      },
      {
        description: "Search the detected project",
        run: "release list 1.2",
      },
      {
        description: "Show the worst crash-free session rates first",
        run: "release list --sort cfs",
      },
      {
        description: "Filter by environment",
        run: "release list my-org/ 'environment:production'",
      },
      {
        description: "Show the last 7 days of health data",
        run: "release list --period 7d",
      },
      { description: "Output as JSON", run: "release list --json" },
      {
        description: "Fetch the next page",
        run: "release list my-org/ -c next",
      },
    ],
  },
  output: {
    human: formatListHuman,
    jsonTransform: (result: ListResult<ReleaseWithOrg>, fields?: string[]) =>
      jsonTransformListResult(result, fields),
    schema: listOrArrayOf(ReleaseListItemSchema),
  },
  parameters: {
    positional: {
      kind: "tuple" as const,
      parameters: [
        {
          ...LIST_ORG_TARGET_POSITIONAL.parameters[0],
          brief:
            "<org>/ (all projects), <org>/<project>, or <name> (a project, else matching versions)",
        },
        {
          placeholder: "query",
          brief:
            "Part of a version, or release search syntax; covers all environments unless it names one",
          parse: textParser((value: string) => sanitizeQuery(value)),
          optional: true as const,
        },
      ],
    },
    flags: {
      limit: buildListLimitFlag("releases"),
      sort: {
        kind: "parsed" as const,
        parse: choiceParser(VALID_SORT_VALUES, parseSortFlag),
        brief:
          "Sort: date, sessions, users, crash_free_sessions (cfs), crash_free_users (cfu)",
        default: DEFAULT_SORT,
      },
      // Deprecated: the search filters by environment too.
      environment: {
        kind: "parsed" as const,
        parse: parseEnvironmentList,
        brief: "Filter by environment (same as searching 'environment:<name>')",
        variadic: true as const,
        optional: true as const,
        hidden: true as const,
      },
      period: {
        kind: "parsed" as const,
        parse: choiceParser(RELEASE_HEALTH_PERIODS, parsePeriodFlag),
        brief: "Health data period: 1h, 24h, 48h, 7d, 14d, 30d, or 90d",
        default: DEFAULT_PERIOD,
      },
      status: {
        kind: "parsed" as const,
        parse: choiceParser(RELEASE_STATUSES),
        brief: "Filter by status: open (default) or archived",
        default: DEFAULT_STATUS,
      },
    },
    aliases: {
      ...LIST_BASE_ALIASES,
      s: "sort",
      e: "environment",
      t: "period",
    },
  },
  async *func(
    this: SentryContext,
    flags: ListFlags,
    target: ListCommandTarget,
    query?: string,
  ) {
    const { cwd } = this;
    const { parsed } = await target.resolved;
    // Flatten: -e prod,dev -e staging → ["prod", "dev", "staging"]
    const envFilter = flags.environment
      ? [...flags.environment]
          .flatMap((v) => v.split(","))
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;
    if (envFilter) {
      log.warn(
        `--environment is deprecated: use a search, such as ${sentry`release list my-org/ 'environment:production'`}`,
      );
    }
    const extra: ExtraApiOptions = {
      query,
      sort: flags.sort,
      environment: envFilter,
      summaryStatsPeriod: flags.period,
      status: flags.status,
    };

    // Smart env default: without a search, when we know the project, check
    // if "production"/"prod" exists and auto-select it. Applies to explicit
    // (org/project) here; auto-detect handles its own default in the override.
    const resolvedExtra = await resolveEnvForParsedTarget(extra, parsed);
    const config = buildReleaseListConfig(resolvedExtra);
    const result = await dispatchOrgScopedList({
      config,
      cwd,
      flags,
      parsed,
      overrides: {
        "auto-detect": (ctx: HandlerContext<"auto-detect">) =>
          handleAutoDetectWithProject(resolvedExtra, ctx),
      },
      // With a query, the first word can only be the project
      searchMissingProject: query
        ? undefined
        : (word) => searchReleases(word, extra, { cwd, flags }),
    });
    yield new CommandOutput(result);
    // Only return the env hint here — result.hint is already rendered
    // by formatListHuman (for empty results) or as the header (for non-empty).
    // Returning it again would duplicate the text.
    if (resolvedExtra.environment && !envFilter) {
      return {
        hint: formatDefaultEnvironmentHint(resolvedExtra.environment),
      };
    }
    return { hint: result.hint };
  },
});
