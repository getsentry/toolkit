/**
 * sentry project create
 *
 * Create one or more Sentry projects.
 * Supports `[<org>/]<name>:<platform>` pairs for one or more projects.
 *
 * ## Flow
 *
 * 1. Parse one or more name:platform pairs and extract any org prefix
 * 2. Resolve org → positional prefix > env vars > config defaults > DSN auto-detection
 *    (all names must share one org)
 * 3. Find the repository to link: --repo (must exist in the org), or the
 *    local git remote when it matches one of the org's repositories
 * 4. For each name: resolve team + create project (fetch DSN, build URL),
 *    then link the repository with a root code mapping
 * 5. Display results (one block per project), with the platform's setup
 *    guide, supported signals, and `sentry wizard` command when it has one
 * 6. In a terminal, offer to run the wizard for a single new project
 *
 * Every project is a `name:platform` pair (e.g. `sentry project create
 * web:javascript api:python-django`). The platform must always be attached
 * with `:` — there is no space-separated form, with or without an explicit
 * org. Project names cannot contain whitespace. A name that is a valid slug
 * is also sent as the project's slug, so the project gets exactly that slug.
 */

import { isatty } from "node:tty";
import { buildProjectSetup } from "@sentry/toolkit-core/project-setup";
import type { SentryContext } from "../../context.js";
import { ProjectCreateOutputSchema } from "../../generated/output-schemas/project.js";
import {
  type CreatedProjectDetails,
  createProjectWithAutoTeam,
  createProjectWithDsn,
  findSentryRepository,
  listTeams,
  MEMBER_PROJECT_CREATION_DISABLED_DETAIL,
} from "../../lib/api-client.js";
import { uploadCodeMappings } from "../../lib/api/code-mappings.js";
import { linkProjectToRepository } from "../../lib/api/repositories.js";
import { ORG_FANOUT_CONCURRENCY } from "../../lib/api/infrastructure.js";
import { sentry } from "../../lib/app-identity.js";
import { parseOrgProjectInput } from "../../lib/arg-parsing.js";
import { isCi } from "../../lib/ci.js";
import { buildCommand } from "../../lib/command.js";
import {
  parseGitRepo,
  parseTeam,
  PROJECT_SPEC_TARGET,
} from "../../lib/completion-target.js";
import {
  ApiError,
  CliError,
  ContextError,
  ResolutionError,
  ValidationError,
  withAuthGuard,
} from "../../lib/errors.js";
import { detectAgent } from "../../lib/detect-agent.js";
import { getEnv } from "../../lib/env.js";
import { mapBounded } from "../../lib/fan-out.js";
import {
  formatProjectCreateOutput,
  type ProjectCreatedResult,
  type ProjectCreateOutput,
  type ProjectCreateSetup,
} from "../../lib/formatters/human.js";
import { clearRepoProjectCache } from "../../lib/db/repo-project-cache.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { inferRepositoryName } from "../../lib/git.js";
import { logger } from "../../lib/logger.js";
import { DRY_RUN_ALIASES, DRY_RUN_FLAG } from "../../lib/mutate-command.js";
import { renderPlatformGrid } from "../../lib/platform-grid.js";
import { prompt } from "../../lib/prompt.js";
import {
  type BoundArguments,
  boundArguments,
  formatArgs,
  type PositionalArg,
} from "../../lib/positional-parse.js";
import { COMMON_PLATFORMS, suggestPlatform } from "../../lib/platforms.js";
import { getPlatformIds } from "../../lib/release-registry.js";
import { type ResolvedOrg, resolveOrg } from "../../lib/resolve-target.js";
import {
  buildOrgNotFoundError,
  type ResolvedTeam,
  resolveOrCreateTeam,
} from "../../lib/resolve-team.js";
import { applySentryUrlContext } from "../../lib/sentry-url-parser.js";
import { buildRepositorySettingsUrl } from "../../lib/sentry-web-urls.js";
import { isTelemetryEnabled } from "../../lib/telemetry.js";
import { slugify } from "../../lib/utils.js";
import {
  launchWizard,
  WIZARD_INTEGRATIONS,
  type WizardIntegration,
  wizardForPlatform,
} from "../../lib/wizard/run.js";
import type { SentryRepository } from "../../types/index.js";

const log = logger.withTag("project.create");
const WHITESPACE_RE = /\s/;
/** Sentry's project slug rule (`MIXED_SLUG_PATTERN` in sentry/utils/slug.py). */
const PROJECT_SLUG_RE = /^(?![0-9]+$)[a-z0-9_-]+$/;

/**
 * The slug to request for a project name: the name itself when it is a
 * valid slug, so the project gets exactly that slug (or a conflict error)
 * instead of a server-picked variant. Other names let Sentry derive one.
 */
function requestedSlug(name: string): string | undefined {
  return PROJECT_SLUG_RE.test(name) ? name : undefined;
}

/** Full usage hint shown in errors and help text. */
const ARGS: readonly PositionalArg[] = [
  { name: "name:platform", prefix: "org", variadic: true },
];
const usageHint = () => sentry`project create ${formatArgs(ARGS)}`;

type CreateFlags = {
  readonly team?: string;
  readonly repo?: string;
  readonly "default-rules"?: boolean;
  readonly "dry-run": boolean;
  readonly json: boolean;
  readonly fields?: string[];
};

/**
 * Normalize common platform format mistakes.
 *
 * Sentry's SDK guide URLs use dots (e.g., `sentry.io/for/javascript.nextjs`)
 * but platform identifiers use hyphens (`javascript-nextjs`). Users often
 * copy the dot-notation directly. This auto-corrects dots to hyphens and
 * adds a warning to `warnings`, which the resolver logs, following the same
 * pattern as `normalizeFields` in `api.ts`.
 *
 * Safe to auto-correct because the input is already invalid (dots are never
 * valid in platform identifiers) and the correction is unambiguous.
 */
function normalizePlatform(platform: string, warnings: string[]): string {
  if (!platform.includes(".")) {
    return platform;
  }
  const corrected = platform.replace(/\./g, "-");
  warnings.push(
    `Platform '${platform}' uses '.' instead of '-' — interpreting as '${corrected}'`,
  );
  return corrected;
}

/**
 * Check whether an API error is about an invalid platform value.
 * Relies on Sentry's error message wording — may need updating if the API changes.
 */
function isPlatformError(error: ApiError): boolean {
  const detail = error.detail ?? error.message;
  return detail.includes("platform") && detail.includes("Invalid");
}

/**
 * Build a user-friendly error message for missing or invalid platform.
 *
 * @param nameArg - The project name to echo in the usage example
 * @param platform - The invalid platform string, if provided
 * @param suggestions - Valid platforms close to `platform`
 */
function buildPlatformError(
  nameArg: string,
  platform?: string,
  suggestions: readonly string[] = [],
): string {
  const heading = platform
    ? `Invalid platform '${platform}'.`
    : "Platform is required.";

  const didYouMean =
    suggestions.length > 0
      ? `\nDid you mean?\n${renderPlatformGrid(suggestions)}`
      : "";

  const platformTable = renderPlatformGrid([...COMMON_PLATFORMS]);

  return (
    `${heading}\n` +
    didYouMean +
    "\nUsage:\n" +
    `  ${sentry`project create ${nameArg}:<platform>`}\n\n` +
    `Common platforms:\n\n${platformTable}\n` +
    `Run '${sentry`platform list`}' to see all valid platform identifiers.\n` +
    `Run '${sentry`project create <name>:<platform>`}' with any valid Sentry platform identifier.`
  );
}

/**
 * Disambiguate a 404 from the create project endpoint.
 *
 * The `/teams/{org}/{team}/projects/` endpoint returns 404 for both
 * a bad org and a bad team. This helper calls `listTeams` to determine
 * which is wrong, then throws an actionable error.
 *
 * Only called on the error path — no cost to the happy path.
 */
async function handleCreateProject404(opts: {
  orgSlug: string;
  teamSlug: string;
  name: string;
  platform: string;
  detectedFrom?: string | undefined;
}): Promise<never> {
  const { orgSlug, teamSlug, name, platform, detectedFrom } = opts;

  const teamsResult = await withAuthGuard(() => listTeams(orgSlug));
  const teams = teamsResult.ok ? teamsResult.value : null;
  const listTeamsError = teamsResult.ok ? null : teamsResult.error;

  // listTeams succeeded → org is valid, diagnose the team
  if (teams !== null) {
    const teamExists = teams.some((t) => t.slug === teamSlug);
    if (teamExists) {
      // Team is in the list but the create endpoint still returned 404 —
      // likely a permissions issue (rare; Sentry usually returns 403)
      throw new CliError(
        `Failed to create project '${name}' in ${orgSlug}.\n\n` +
          `Team '${teamSlug}' exists but the request was rejected. ` +
          "You may lack permission to create projects in this team.",
      );
    }

    if (teams.length > 0) {
      throw new ResolutionError(
        `Team '${teamSlug}'`,
        `not found in ${orgSlug}`,
        sentry`project create ${orgSlug}/${name}:${platform} --team <team-slug>`,
        [`Available teams: ${teams.map((t) => t.slug).join(", ")}`],
      );
    }
    throw new CliError(
      `No teams found in ${orgSlug}.\n\n` +
        "Create a team first, then try again.",
    );
  }

  // listTeams returned 404 → org doesn't exist
  // Delegates to shared helper that handles DSN org ID resolution and org listing
  if (listTeamsError instanceof ApiError && listTeamsError.status === 404) {
    return await buildOrgNotFoundError(orgSlug, usageHint(), detectedFrom);
  }

  // listTeams failed for other reasons (403, 5xx, network) — can't disambiguate
  throw new ResolutionError(
    `Project '${name}' in ${orgSlug}`,
    "could not be created",
    sentry`project create ${orgSlug}/${name}:${platform} --team <team-slug>`,
    [
      "The organization or team may not exist, or you may lack access",
      `List teams: ${sentry`team list ${orgSlug}/`}`,
    ],
  );
}

/**
 * Resolve the team to show in a --dry-run preview.
 *
 * Mirrors the non-dry-run fallback: if resolveOrCreateTeam 403s (member lacks
 * team:read), the real run would use POST /organizations/{org}/projects/ which
 * auto-creates a personal team. Show a placeholder instead of failing.
 */
async function resolveDryRunTeam(
  orgSlug: string,
  opts: {
    team?: string | undefined;
    detectedFrom?: string | undefined;
    autoCreateSlug: string;
  },
): Promise<ResolvedTeam> {
  try {
    return await resolveOrCreateTeam(orgSlug, {
      team: opts.team,
      detectedFrom: opts.detectedFrom,
      usageHint: usageHint(),
      autoCreateSlug: opts.autoCreateSlug,
      dryRun: true,
    });
  } catch (error) {
    // 403 from listTeams: member lacks team:read. The real run falls back to the
    // org-scoped endpoint which auto-creates a personal team. Preview that outcome.
    if (!(error instanceof ApiError && error.status === 403) || opts.team) {
      throw error;
    }
    log.debug(
      "403 on listTeams in dry-run — previewing org-scoped fallback outcome",
    );
    return { slug: "team-<username>", source: "auto-created" };
  }
}

/** Inputs shared by both project-creation endpoints. */
type CreateProjectBaseOpts = {
  /** Organization slug that will own the project. */
  orgSlug: string;
  /** Project display name. */
  name: string;
  /** Validated Sentry platform identifier. */
  platform: string;
  /** Pass `false` to skip creating the default alert rule. */
  defaultRules?: boolean | undefined;
  /** Requested project slug; Sentry derives one from the name when omitted. */
  slug?: string | undefined;
};

/** Inputs required by the team-scoped project-creation endpoint. */
type CreateProjectOpts = CreateProjectBaseOpts & {
  /** Team slug that will own the project. */
  teamSlug: string;
  /** Source used to resolve the organization, when auto-detected. */
  detectedFrom?: string | undefined;
};

/**
 * Fallback project creation via POST /organizations/{org}/projects/.
 *
 * Used when the team-scoped flow 403s (member lacks project:write or can't
 * create teams). Returns the created project details plus the team slug the
 * server auto-created. Surfaces a clear policy error if the org has disabled
 * member project creation entirely.
 */
async function createProjectWithAutoTeamFallback(
  opts: CreateProjectBaseOpts,
): Promise<
  CreatedProjectDetails & {
    teamSlug: string;
    teamSource: ResolvedTeam["source"];
  }
> {
  const { orgSlug, name, platform, defaultRules, slug } = opts;
  let result: Awaited<ReturnType<typeof createProjectWithAutoTeam>>;
  try {
    result = await createProjectWithAutoTeam(orgSlug, {
      name,
      platform,
      ...(slug !== undefined && { slug }),
      ...(defaultRules !== undefined && { default_rules: defaultRules }),
    });
  } catch (error) {
    if (!(error instanceof ApiError)) {
      throw error;
    }
    if (
      error.status === 403 &&
      error.detail?.includes(MEMBER_PROJECT_CREATION_DISABLED_DETAIL)
    ) {
      throw new ApiError(
        `Failed to create project '${name}' in ${orgSlug} (HTTP 403).\n\n` +
          "Your organization has disabled project creation for members.\n" +
          "Ask an org owner or manager to enable it in Organization Settings → Member Roles,\n" +
          "or ask them to create the project and add you to it.",
        403,
        error.detail,
        error.endpoint,
      );
    }
    return handleCreateApiError(error, opts);
  }
  return {
    project: result.project,
    dsn: result.dsn,
    url: result.url,
    teamSlug: result.team_slug,
    teamSource: "auto-created",
  };
}

/**
 * A project with this name or slug already exists in the org (HTTP
 * 409). Shared by the team-scoped and org-scoped fallback create paths so the
 * "already exists" message and the `project view` hint stay in one place.
 */
function projectExistsError(
  orgSlug: string,
  name: string,
  requestedSlug: string | undefined,
): CliError {
  const slug = requestedSlug ?? slugify(name);
  const what = requestedSlug ? `with the slug '${slug}'` : `named '${name}'`;
  return new CliError(
    `A project ${what} already exists in ${orgSlug}.\n\n` +
      `View it: ${sentry`project view ${orgSlug}/${slug}`}`,
  );
}

/**
 * Map errors shared by both project-creation endpoints to actionable output.
 * Endpoint-specific errors must be handled before calling this function.
 */
function handleCreateApiError(
  error: ApiError,
  opts: CreateProjectBaseOpts,
): never {
  const { orgSlug, name, platform } = opts;
  if (error.status === 409) {
    throw projectExistsError(orgSlug, name, opts.slug);
  }
  if (error.status === 400 && isPlatformError(error)) {
    throw new CliError(buildPlatformError(`${orgSlug}/${name}`, platform));
  }
  // Re-throw as ApiError (not CliError) so the 401–499 user-error silencing in
  // error-reporting.ts applies — e.g. a 403 "feature disabled for members" is a
  // permission issue, not a CLI bug. 5xx and network errors still get captured.
  // The message is kept short — ApiError.format() appends detail/endpoint.
  throw new ApiError(
    `Failed to create project '${name}' in ${orgSlug} (HTTP ${error.status}).`,
    error.status,
    error.detail,
    error.endpoint,
  );
}

/**
 * Create a project (with DSN + URL) with user-friendly error handling.
 * Wraps API errors with actionable messages instead of raw HTTP status codes.
 */
async function createProjectWithErrors(
  opts: CreateProjectOpts,
): Promise<CreatedProjectDetails> {
  const { orgSlug, teamSlug, name, platform, defaultRules, slug } = opts;
  try {
    return await createProjectWithDsn(orgSlug, teamSlug, {
      name,
      platform,
      ...(slug !== undefined && { slug }),
      ...(defaultRules !== undefined && { default_rules: defaultRules }),
    });
  } catch (error) {
    if (!(error instanceof ApiError)) {
      throw error;
    }
    if (error.status === 404) {
      return await handleCreateProject404(opts);
    }
    return handleCreateApiError(error, opts);
  }
}

/** A validated project specification parsed from the command positionals. */
type ParsedProjectSpec = {
  /** Explicit organization slug, when the name used org/name syntax. */
  org?: string | undefined;
  /** Project display name. */
  name: string;
  /** Sentry platform identifier, validated when the org resolves. */
  platform: string;
};

/** `project create`'s positionals, parsed. */
type ProjectSpecsInput = {
  /** Org prefix the names share, if any */
  readonly explicitOrg?: string | undefined;
  readonly parsed: readonly ParsedProjectSpec[];
  /** Server of a pasted Sentry URL, for `applySentryUrlContext` */
  readonly baseUrl?: string | undefined;
  readonly warnings: readonly string[];
};

/** `project create`'s `[<org>/]<name>:<platform>...` arguments. */
export type ProjectCreateArguments = BoundArguments<
  ProjectSpecsInput,
  ResolvedOrg
>;

/**
 * Parse and validate a project name independently from its platform source.
 * Project names cannot contain whitespace in either supported syntax.
 *
 * @param baseUrls - Collects the server of a pasted Sentry URL
 */
function parseProjectName(
  rawName: string,
  platform: string,
  baseUrls: string[],
): ParsedProjectSpec {
  if (rawName.trim() === "") {
    throw new ValidationError("Project name cannot be empty.", "name");
  }
  if (WHITESPACE_RE.test(rawName)) {
    throw new ValidationError(
      `Project name '${rawName}' cannot contain whitespace.`,
      "name",
    );
  }

  const { parsed: parsedName, baseUrl } = parseOrgProjectInput(rawName);
  if (baseUrl) {
    baseUrls.push(baseUrl);
  }
  switch (parsedName.type) {
    case "explicit":
      return {
        org: parsedName.org,
        name: parsedName.project,
        platform,
      };
    case "project-search":
      return {
        org: parsedName.org,
        name: parsedName.projectSlug,
        platform,
      };
    case "org-all":
      throw new ContextError("Project name", usageHint(), [
        `'${rawName}' looks like an org, not a project name.`,
      ]);
    case "auto-detect":
      throw new ValidationError("Project name cannot be empty.", "name");
    default:
      throw new ContextError("Project name", usageHint(), []);
  }
}

/** Normalize a platform associated with a project name. */
function parseProjectPlatform(
  rawName: string,
  rawPlatform: string,
  warnings: string[],
): string {
  const trimmedPlatform = rawPlatform.trim();
  if (trimmedPlatform === "") {
    throw new ValidationError(buildPlatformError(rawName), "platform");
  }
  return normalizePlatform(trimmedPlatform, warnings);
}

/**
 * Reject the first platform that Sentry doesn't accept, by the release
 * registry's list, with the valid platforms closest to it.
 */
async function assertValidPlatforms(
  parsed: readonly ParsedProjectSpec[],
): Promise<void> {
  const platforms = await getPlatformIds();
  const invalid = parsed.find(({ platform }) => !platforms.includes(platform));
  if (invalid) {
    throw new ValidationError(
      buildPlatformError(
        invalid.name,
        invalid.platform,
        suggestPlatform(invalid.platform, platforms),
      ),
      "platform",
    );
  }
}

/**
 * Parse one required `<name>:<platform>` pair. The final colon is the
 * separator so project names may contain earlier colons. There is no
 * space-separated fallback — the platform must always be attached with `:`,
 * with or without an explicit org prefix on the name.
 */
function parsePairedProjectSpec(
  rawSpec: string,
  warnings: string[],
  baseUrls: string[],
): ParsedProjectSpec {
  const separatorIndex = rawSpec.lastIndexOf(":");
  if (separatorIndex === -1) {
    throw new ValidationError(
      `Project '${rawSpec}' must use <name>:<platform> syntax.`,
      "project",
    );
  }

  const rawName = rawSpec.slice(0, separatorIndex);
  const platform = parseProjectPlatform(
    rawName,
    rawSpec.slice(separatorIndex + 1),
    warnings,
  );
  return parseProjectName(rawName, platform, baseUrls);
}

/**
 * Parse one or more `[<org>/]<name>:<platform>` pairs, then require explicit
 * org prefixes to agree. A lone positional with no colon at all gets a
 * friendlier "platform is required" error instead of the generic syntax error.
 * Has no side effects: warnings and a pasted URL's server are returned.
 */
function parseProjectSpecs(rawSpecs: readonly string[]): ProjectSpecsInput {
  if (rawSpecs.length === 0) {
    throw new ContextError("Project specification", usageHint(), []);
  }

  if (rawSpecs.length === 1 && !rawSpecs[0]?.includes(":")) {
    throw new ValidationError(
      buildPlatformError(rawSpecs[0] ?? ""),
      "platform",
    );
  }
  const warnings: string[] = [];
  const baseUrls: string[] = [];
  const parsed = rawSpecs.map((spec) =>
    parsePairedProjectSpec(spec, warnings, baseUrls),
  );

  const orgs = new Set(
    parsed.map((p) => p.org).filter((o): o is string => Boolean(o)),
  );
  if (orgs.size > 1) {
    throw new ValidationError(
      `Cannot create projects across multiple organizations (${[...orgs].join(", ")}).\n\n` +
        "All names must belong to the same org.",
      "organization",
    );
  }
  const [explicitOrg] = orgs;
  // Applied in order before, so the last pasted URL's server won
  return { explicitOrg, parsed, baseUrl: baseUrls.at(-1), warnings };
}

/**
 * Resolve the org every project is created in, after applying a pasted
 * URL's server, logging the parse's warnings, and checking the platforms.
 *
 * @throws {ValidationError} When a platform isn't valid
 * @throws {ContextError} When no org is given or detected
 */
async function resolveProjectSpecsOrg(
  input: ProjectSpecsInput,
  cwd: string,
): Promise<ResolvedOrg> {
  if (input.baseUrl) {
    applySentryUrlContext(input.baseUrl);
  }
  for (const warning of input.warnings) {
    log.warn(warning);
  }
  await assertValidPlatforms(input.parsed);
  const resolved = await resolveOrg({ org: input.explicitOrg, cwd });
  if (!resolved) {
    throw new ContextError("Organization", usageHint(), [
      `Include org in name: ${usageHint()}`,
    ]);
  }
  return resolved;
}

/**
 * Find the `--repo` repository among the org's repositories, before any
 * project is created, so a typo cannot leave an unwanted project behind.
 *
 * @throws {ResolutionError} When the org has no repository with that name
 */
async function resolveRepository(
  orgSlug: string,
  repository: string,
): Promise<SentryRepository> {
  const { match, candidates } = await findSentryRepository(orgSlug, repository);
  if (match) {
    return match;
  }
  const similar = [...new Set(candidates.map((r) => r.name))].slice(0, 3);
  throw new ResolutionError(
    `Repository '${repository}'`,
    `not found in ${orgSlug}`,
    sentry`repo list ${orgSlug}/`,
    [
      ...(similar.length > 0
        ? [`Similar repositories: ${similar.join(", ")}`]
        : []),
      `Connect it through a source code integration first: ${buildRepositorySettingsUrl(orgSlug)}`,
    ],
  );
}

/**
 * Find the org repository that matches the local git remote (`upstream`,
 * then `origin`), for linking when `--repo` is not given.
 *
 * Best-effort: no remote, no match, or a failed lookup links nothing.
 */
async function inferRepository(
  orgSlug: string,
  cwd: string,
): Promise<SentryRepository | undefined> {
  const local = inferRepositoryName(cwd);
  if (!local) {
    return;
  }
  try {
    const { match } = await findSentryRepository(orgSlug, local.name);
    if (!match) {
      log.debug(
        `The '${local.remote}' git remote (${local.name}) is not connected to ${orgSlug}; not linking a repository`,
      );
    }
    return match;
  } catch (error) {
    log.debug(`Could not look up ${local.name} in ${orgSlug}`, error);
    return;
  }
}

/**
 * Link a repository to a new project with a root code mapping (empty stack
 * and source roots), so stack frames resolve to files in the repository,
 * and record the project as one the CLI linked to the repository, so
 * lookups by the checkout's repository find it.
 *
 * Best-effort: the project already exists, so a failure is logged and
 * reported as not linked instead of failing the command.
 */
async function linkRepository(
  orgSlug: string,
  projectSlug: string,
  repository: SentryRepository,
): Promise<boolean> {
  const [linked] = await Promise.all([
    createRootCodeMapping(orgSlug, projectSlug, repository),
    recordRepositoryLink(orgSlug, projectSlug, repository),
  ]);
  return linked;
}

/**
 * Record the project as linked to the repository, with the `cli` source.
 * Best-effort, and quiet on failure: the code mapping is what the output
 * reports.
 */
async function recordRepositoryLink(
  orgSlug: string,
  projectSlug: string,
  repository: SentryRepository,
): Promise<void> {
  try {
    await linkProjectToRepository(orgSlug, projectSlug, repository.id);
    clearRepoProjectCache();
  } catch (error) {
    log.debug(
      `Could not record '${orgSlug}/${projectSlug}' as linked to ${repository.name}`,
      error,
    );
  }
}

/** Create the root code mapping, returning whether it was saved. */
async function createRootCodeMapping(
  orgSlug: string,
  projectSlug: string,
  repository: SentryRepository,
): Promise<boolean> {
  try {
    const result = await uploadCodeMappings({
      org: orgSlug,
      project: projectSlug,
      repository: repository.name,
      provider:
        repository.provider.id.replace(/^integrations:/, "") || undefined,
      mappings: [{ stackRoot: "", sourceRoot: "" }],
    });
    return (
      result.errors === 0 &&
      result.mappings.some(
        (m) => m.status === "created" || m.status === "updated",
      )
    );
  } catch (error) {
    log.warn(
      `Created project '${projectSlug}' but could not link repository '${repository.name}': ${error instanceof Error ? error.message : String(error)}`,
    );
    return false;
  }
}

/**
 * Preserve the existing object shape for a single create while giving every
 * batch—complete or partial—a stable array shape.
 */
function buildProjectCreateOutput(
  results: ProjectCreatedResult[],
  requestedCount: number,
): ProjectCreateOutput {
  const [singleResult] = results;
  return requestedCount === 1 && singleResult ? singleResult : results;
}

/**
 * Create a single project end-to-end (team resolve → create → fallback),
 * returning the display result. Handles --dry-run internally.
 */
async function createOneProject(opts: {
  orgSlug: string;
  name: string;
  platform: string;
  flags: CreateFlags;
  detectedFrom?: string | undefined;
  /**
   * Slug to use when auto-creating a team in an org with no teams. Shared
   * across a multi-project batch so every project lands in (or previews) the
   * one team the first project creates — rather than each resolving its own.
   */
  teamAutoCreateSlug?: string | undefined;
  /** Repository to link, already found in the org. */
  repository?: SentryRepository | undefined;
}): Promise<ProjectCreatedResult> {
  const { orgSlug, name, platform, flags, detectedFrom, repository } = opts;
  const slug = requestedSlug(name);
  const expectedSlug = slug ?? slugify(name);
  const autoCreateSlug = opts.teamAutoCreateSlug ?? expectedSlug;

  if (flags["dry-run"]) {
    const team = await resolveDryRunTeam(orgSlug, {
      team: flags.team,
      detectedFrom,
      autoCreateSlug,
    });
    return {
      project: { id: "", slug: expectedSlug, name, platform },
      orgSlug,
      teamSlug: team.slug,
      teamSource: team.source,
      requestedPlatform: platform,
      dsn: null,
      url: "",
      slugDiverged: false,
      expectedSlug,
      dryRun: true,
      repository: repository ? { name: repository.name, linked: false } : null,
      setup: projectSetup(platform, orgSlug, expectedSlug),
    };
  }

  let teamSlug: string;
  let teamSource: ResolvedTeam["source"];
  let projectDetails: CreatedProjectDetails;
  const defaultRules = flags["default-rules"];

  try {
    const team: ResolvedTeam = await resolveOrCreateTeam(orgSlug, {
      team: flags.team,
      detectedFrom,
      usageHint: usageHint(),
      autoCreateSlug,
    });
    teamSlug = team.slug;
    teamSource = team.source;
    projectDetails = await createProjectWithErrors({
      orgSlug,
      teamSlug,
      name,
      platform,
      defaultRules,
      slug,
      detectedFrom,
    });
  } catch (error) {
    // 403 means the user lacks permission to create or access teams, or to
    // create projects on the resolved team. Fall back to the org-scoped endpoint
    // which requires only project:read and auto-creates a personal team.
    // Skip the fallback when --team was explicit: the 403 is meaningful there.
    if (!(error instanceof ApiError && error.status === 403) || flags.team) {
      throw error;
    }
    // Policy 403: org has disabled member project creation. The org-scoped
    // endpoint enforces the same flag — re-throw to avoid a wasted round-trip.
    if (error.detail?.includes(MEMBER_PROJECT_CREATION_DISABLED_DETAIL)) {
      throw error;
    }
    log.debug("403 on team-based flow — falling back to org-scoped endpoint");
    const fallback = await createProjectWithAutoTeamFallback({
      orgSlug,
      name,
      platform,
      defaultRules,
      slug,
    });
    teamSlug = fallback.teamSlug;
    teamSource = fallback.teamSource;
    projectDetails = fallback;
  }

  const { project, dsn, url } = projectDetails;
  const linked = repository
    ? await linkRepository(orgSlug, project.slug, repository)
    : false;
  return {
    project,
    orgSlug,
    teamSlug,
    teamSource,
    requestedPlatform: platform,
    dsn,
    url,
    slugDiverged: project.slug !== expectedSlug,
    expectedSlug,
    repository: repository ? { name: repository.name, linked } : null,
    setup: projectSetup(platform, orgSlug, project.slug),
  };
}

/**
 * The platform's setup guide and signals, with the `sentry wizard` command
 * for the project when the platform has a wizard. Local data only.
 */
function projectSetup(
  platform: string,
  orgSlug: string,
  projectSlug: string,
): ProjectCreateSetup {
  const setup = buildProjectSetup(platform, null);
  const integration = wizardForPlatform(platform);
  if (!(setup && integration)) {
    return setup;
  }
  return {
    ...setup,
    wizard: wizardCommand(orgSlug, projectSlug, integration),
  };
}

/** The `sentry wizard` command that sets up a project with `integration`. */
function wizardCommand(
  orgSlug: string,
  projectSlug: string,
  integration: WizardIntegration,
): string {
  return sentry`wizard ${orgSlug}/${projectSlug} ${integration}`;
}

/**
 * Whether the user can answer a prompt: a terminal on stdin and stdout, no
 * `--json`, and not CI or a coding agent.
 */
function canPrompt(flags: CreateFlags): boolean {
  return (
    !flags.json &&
    isatty(0) &&
    isatty(1) &&
    !isCi(getEnv()) &&
    detectAgent() === undefined
  );
}

/**
 * Ask whether to run `integration`'s wizard for the new project in the
 * current directory (default no), and run it through `sentry wizard`'s code
 * path on yes.
 *
 * @returns Whether the wizard ran
 */
async function offerWizard(
  result: ProjectCreatedResult,
  integration: WizardIntegration,
): Promise<boolean> {
  const label = WIZARD_INTEGRATIONS.find(({ id }) => id === integration)?.label;
  const answer = await prompt(
    `Run the ${label ?? integration} wizard in this directory now?`,
    { type: "confirm", initial: false },
  );
  // clack resolves to its cancel symbol on Ctrl+C.
  if (answer !== true) {
    return false;
  }
  await launchWizard({
    integration,
    wizardOptions: {
      telemetryEnabled: isTelemetryEnabled(),
      target: {
        type: "explicit",
        org: result.orgSlug,
        project: result.project.slug,
      },
      forceInstall: false,
      ignoreGitChanges: false,
      spotlight: false,
    },
  });
  return true;
}

export const createCommand = buildCommand({
  docs: {
    brief: "Create one or more projects",
    fullDescription:
      "Create Sentry projects in an organization.\n\n" +
      "Names support org/name syntax to specify the organization explicitly.\n" +
      "If omitted, the org is auto-detected from config defaults. Project names\n" +
      "cannot contain whitespace.\n\n" +
      "Every project is a name:platform pair. Create several projects at once\n" +
      "by passing multiple pairs as separate arguments. All projects share one org.\n\n" +
      "Projects are created under a team. Without --team, a default team is\n" +
      "chosen: your teams first, preferring ones you administer, then the oldest.\n" +
      "If no teams exist, one is created.\n\n" +
      "A name that is a valid slug (lowercase letters, digits, - and _) is also\n" +
      "the project's slug. Otherwise Sentry derives the slug from the name.\n\n" +
      "The project is linked, with a root code mapping, to a repository already\n" +
      "connected to the org through a source code integration: --repo, or else\n" +
      "the local git remote (upstream, then origin) when the org has it.\n\n" +
      "The output lists the setup guide and the signals (errors, traces, logs,\n" +
      "...) the platform supports, each with a docs link. When the platform has\n" +
      "a setup wizard, it also gives the `sentry wizard` command for the project,\n" +
      "and in a terminal, after creating one project, asks whether to run it in\n" +
      "the current directory (default no). It never asks with --json, in CI, or\n" +
      "without a terminal; then, or when you answer no, a closing hint names\n" +
      "the wizard command to run later.",
    examples: [
      {
        description: "Create a project (every project is a name:platform pair)",
        run: "project create my-new-app:javascript-nextjs",
      },
      {
        description: "Create several projects with their own platforms",
        run: "project create web:javascript api:python-django worker:node",
      },
      {
        description: "Create under a specific organization and team",
        run: "project create my-org/my-new-app:python --team backend-team",
      },
      {
        description: "Link a repository other than the local git remote",
        run: "project create my-org/api:python-django --repo my-org/api",
      },
      {
        description: "Create a project without the default alert rule",
        run: "project create my-app:node --no-default-rules",
      },
      {
        description: "Preview without creating",
        run: "project create my-new-app:node --dry-run",
      },
      {
        description: "Output the created project as JSON",
        run: "project create my-app:go --json",
      },
    ],
  },
  output: {
    human: formatProjectCreateOutput,
    schema: ProjectCreateOutputSchema,
    jsonExclude: [
      "slugDiverged",
      "expectedSlug",
      "teamSource",
      "requestedPlatform",
    ],
  },
  parameters: {
    positional: boundArguments({
      args: ARGS,
      kind: PROJECT_SPEC_TARGET,
      brief: "One or more project name and platform pairs",
      parse: parseProjectSpecs,
      resolve: (input: ProjectSpecsInput, context: SentryContext) =>
        resolveProjectSpecsOrg(input, context.cwd),
    }),
    flags: {
      team: {
        kind: "parsed",
        parse: parseTeam,
        brief: "Team to create the project under",
        optional: true,
      },
      repo: {
        kind: "parsed",
        parse: parseGitRepo,
        brief:
          "Repository to link, as owner/repo (default: the local git remote); must already be connected to the org",
        optional: true,
      },
      "default-rules": {
        kind: "boolean",
        brief: "Create the default alert rule for the project (on by default)",
        optional: true,
      },
      "dry-run": DRY_RUN_FLAG,
    },
    aliases: { ...DRY_RUN_ALIASES, t: "team" },
  },
  async *func(
    this: SentryContext,
    flags: CreateFlags,
    args: ProjectCreateArguments,
  ) {
    const { parsed } = args.parsed;

    // Resolve organization once — all projects are created in the same org.
    const resolved = await args.resolved;
    const orgSlug = resolved.org;

    const repository = flags.repo
      ? await resolveRepository(orgSlug, flags.repo)
      : await inferRepository(orgSlug, this.cwd);

    // If the org has no teams, the first project auto-creates one and the rest
    // reuse it. Pin that team slug up front so a real run and a --dry-run
    // preview agree (dry-run never actually creates the team). Search the
    // whole batch, not just parsed[0]: a name that slugifies to "" (e.g.
    // punctuation-only or non-ASCII) must not disable auto-create for every
    // other project in the batch — createOneProject's `??` fallback treats
    // "" as a set value, not a missing one.
    const teamAutoCreateSlug = parsed
      .map((p) => slugify(p.name))
      .find((slug) => slug !== "");

    const create = ({ name, platform }: (typeof parsed)[number]) =>
      createOneProject({
        orgSlug,
        name,
        platform,
        flags,
        detectedFrom: resolved.detectedFrom,
        teamAutoCreateSlug,
        repository,
      });

    // The first project goes alone: in an org with no teams it creates the
    // team the rest then reuse, and concurrent creates would race to make it.
    // The rest go concurrently, with no new create started after a failure.
    // Results are emitted as one value so --json stays parseable, including
    // partial success before an error.
    const [first, ...rest] = parsed;
    const results: ProjectCreatedResult[] = [];
    if (first) {
      results.push(await create(first));
    }
    let failure: { error: unknown } | undefined;
    const settled = await mapBounded(
      rest,
      async (project) => {
        if (failure) {
          return undefined;
        }
        try {
          return await create(project);
        } catch (error) {
          failure ??= { error };
          return undefined;
        }
      },
      ORG_FANOUT_CONCURRENCY,
    );
    for (const result of settled) {
      if (result) {
        results.push(result);
      }
    }
    if (failure) {
      if (results.length > 0) {
        yield new CommandOutput(
          buildProjectCreateOutput(results, parsed.length),
        );
      }
      throw failure.error;
    }

    yield new CommandOutput(buildProjectCreateOutput(results, parsed.length));

    // The wizard sets up the current directory, so it's offered only for a
    // single new project. When it can't be offered or is declined, the
    // footer names the command to run later.
    const [only] = results;
    const integration =
      results.length === 1 && only && !only.dryRun
        ? wizardForPlatform(only.requestedPlatform)
        : undefined;
    if (!(only && integration)) {
      return;
    }
    if (canPrompt(flags) && (await offerWizard(only, integration))) {
      return;
    }
    return {
      hint: `Run \`${wizardCommand(only.orgSlug, only.project.slug, integration)}\` in your app's directory to set up the SDK`,
    };
  },
});
