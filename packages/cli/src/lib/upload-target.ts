/**
 * `[<org>/<project>] <path>...` arguments of the upload commands.
 *
 * An upload command takes the shared org/project target as an optional first
 * argument, before its paths. The first argument is the target only when it
 * is not a file or directory on disk and reads as `<org>/<project>` or
 * `<project>` with slug characters only, so an existing path, `./build`, or
 * `lib.so` is always a path. Parsing decides this with one `stat`; it reads
 * the disk but changes nothing, so it stays free of side effects.
 *
 * Resolving the target checks that it names a project, cheapest source
 * first: a target that matches `SENTRY_ORG`/`SENTRY_PROJECT` (or the org of
 * an org auth token) needs no lookup, nor does a project in the project
 * cache. Otherwise `<org>/<project>` costs one project lookup, and a bare
 * `<project>` the cross-org project search, unless `SENTRY_ORG` names its
 * org. A first argument that is neither a path nor a project fails with one
 * error naming both readings, instead of uploading nothing. One that names a
 * project logs a line to stderr saying so, since a missing build output
 * named like a project would otherwise send the other paths there silently.
 *
 * Commands that take one path (`sourcemap upload <directory>`) pass
 * `single`: a lone argument is then always the path, so a build output that
 * doesn't exist yet (`--allow-empty`) is never read as a target.
 *
 * Without a target, the commands resolve org and project as before:
 * environment, `.sentryclirc`, DSN, defaults, directory name.
 */

import { existsSync } from "node:fs";
import { UnexpectedPositionalError } from "@stricli/core";
import type { SentryContext } from "../context.js";
import { type ParsedOrgProject, parseOrgProjectInput } from "./arg-parsing.js";
import { DIRECTORY_TARGET, FILE_TARGET } from "./completion-target.js";
import { ContextError, ResolutionError } from "./errors.js";
import { logger } from "./logger.js";
import {
  type BoundArguments,
  boundArguments,
  withSdkParams,
} from "./positional-parse.js";
import {
  classifyProjectSearchTarget,
  fetchProjectId,
  projectSearchNotFoundSuggestions,
  type ResolvedTarget,
  resolveFromEnvVars,
  resolveOrgAndProject,
  resolveProjectBoundTarget,
} from "./resolve-target.js";
import { saveRepositoryLink } from "./repository-link.js";
import { resolveEffectiveOrg } from "./region.js";
import { setOrgProjectContext } from "./telemetry.js";

const log = logger.withTag("upload-target");

/** One slug of a target: what Sentry org and project slugs are made of. */
const SLUG_PART_RE = /^[\w-]+$/;

/** The target forms an upload takes: `<org>/<project>` and `<project>`. */
type UploadTargetForm = Extract<
  ParsedOrgProject,
  { type: "explicit" } | { type: "project-search" }
>;

/** The first argument of an upload command, read as its target. */
type UploadTargetArgument = {
  /** What the user typed */
  readonly raw: string;
  readonly parsed: UploadTargetForm;
};

/** Parsed upload arguments: the target, if given, and the paths. */
export type UploadArgumentsInput = {
  /** Paths to upload, in the order given */
  readonly paths: readonly string[];
  /** The first argument, when it is the target rather than a path */
  readonly target?: UploadTargetArgument;
};

/**
 * Upload arguments: `parsed` holds the paths, and `resolved` the org and
 * project to upload to, from the target argument or auto-detected.
 */
export type UploadArguments = BoundArguments<
  UploadArgumentsInput,
  ResolvedTarget
>;

/**
 * Read `arg` as a target when it has slug characters only, in one or two
 * parts. `<org>/` is left out: an upload needs a project.
 */
function parseTargetArgument(arg: string): UploadTargetForm | undefined {
  const parts = arg.split("/");
  if (parts.length > 2 || !parts.every((part) => SLUG_PART_RE.test(part))) {
    return;
  }
  let parsed: ParsedOrgProject;
  try {
    ({ parsed } = parseOrgProjectInput(arg));
  } catch (error) {
    log.debug(`'${arg}' is not a target; reading it as a path`, error);
    return;
  }
  return parsed.type === "explicit" || parsed.type === "project-search"
    ? parsed
    : undefined;
}

/**
 * Split upload arguments into the target, if the first argument is one, and
 * the paths. See the module docs for when the first argument is the target.
 *
 * @param single - The command takes one path: only the first of two
 *   arguments can be the target
 */
export function parseUploadArguments(
  raw: readonly string[],
  single = false,
): UploadArgumentsInput {
  const [first, ...rest] = raw;
  // The SDK passes an omitted target as "" (see `uploadArguments`)
  if (single && raw.length === 2 && first === "") {
    return { paths: rest };
  }
  if (
    first === undefined ||
    (single && raw.length !== 2) ||
    existsSync(first)
  ) {
    return { paths: raw };
  }
  const parsed = parseTargetArgument(first);
  return parsed
    ? { paths: rest, target: { raw: first, parsed } }
    : { paths: raw };
}

/**
 * The help paragraph about the target argument, for a command's
 * `fullDescription`.
 *
 * @param single - The command takes one path
 */
export function uploadTargetDescription(single = false): string {
  const which = single
    ? "With one argument, it is always the path."
    : "A first argument that is an existing file or directory is always a path.";
  return (
    `Pass the target as the first argument, <org>/<project> or <project>. ${which} ` +
    "Without a target, org/project are auto-detected from env vars, a DSN, " +
    "or config defaults."
  );
}

/**
 * Note for a "paths required" error when the only argument was read as the
 * target, so a mistyped path is not reported as just a missing one.
 */
export function uploadTargetNote(
  input: UploadArgumentsInput,
): string | undefined {
  return input.target
    ? `"${input.target.raw}" is not a file or directory, so it was read as <org>/<project>.`
    : undefined;
}

/**
 * The one path of a command that takes `[<org>/<project>] <path>`.
 *
 * Extra arguments fail as Stricli's {@link UnexpectedPositionalError}, as
 * the one-path tuple the commands had did, so v3's `sourcemaps upload ./a
 * ./b` still reruns as one v4 command per directory.
 *
 * @param resource - What the path is, for errors, e.g. "Sourcemap directory"
 * @throws {ContextError} When no path is given
 * @throws {UnexpectedPositionalError} When more than one is
 */
export function requireOnePath(
  input: UploadArgumentsInput,
  resource: string,
  usageHint: string,
): string {
  const [path, ...extra] = input.paths;
  if (path === undefined) {
    throw new ContextError(resource, usageHint, [], uploadTargetNote(input));
  }
  if (extra.length > 0) {
    // Past two arguments, the first can't be the target, but may be meant as one
    const expected = input.paths.length > 2 ? 2 : 1;
    throw new UnexpectedPositionalError(expected, input.paths[expected] ?? "");
  }
  return path;
}

/**
 * Say on stderr that the first argument was read as the target, and how to
 * pass it as a path instead.
 */
function logTargetReading({ raw, parsed }: UploadTargetArgument): void {
  const form = parsed.type === "explicit" ? "<org>/<project>" : "<project>";
  log.info(`Reading "${raw}" as ${form}; pass ./${raw} for a path`);
}

/** The error for a first argument that is neither a path nor a project. */
function notPathOrProjectError(
  raw: string,
  usageHint: string,
  suggestions: string[],
): ResolutionError {
  return new ResolutionError(
    `"${raw}"`,
    "is not a file or directory, and doesn't match a Sentry project",
    usageHint,
    suggestions,
  );
}

/**
 * Check that `org`/`project` is a project, unless the environment names the
 * same one. The project cache answers before the API; any lookup failure but
 * a missing project (such as an org auth token without `project:read`)
 * leaves the upload to report it.
 */
async function resolveNamedProject(
  raw: string,
  named: { org: string; project: string },
  env: ReturnType<typeof resolveFromEnvVars>,
  usageHint: string,
): Promise<ResolvedTarget> {
  const { project } = named;
  let { org } = named;
  if (env?.org !== org || env.project !== project) {
    // A DSN-style org (`o1081365`) maps to its slug before the API sees it,
    // as resolveProjectBoundTarget's explicit branch does
    org = await resolveEffectiveOrg(org);
    try {
      await fetchProjectId(org, project);
    } catch (error) {
      if (error instanceof ResolutionError) {
        throw notPathOrProjectError(raw, usageHint, error.suggestions);
      }
      throw error;
    }
  }
  setOrgProjectContext([org], [project]);
  return { org, project, orgDisplay: org, projectDisplay: project };
}

/**
 * Find a bare `<project>` in the accessible orgs, without fuzzy matching: a
 * mistyped path must not land on a similarly named project.
 */
async function searchProject(
  raw: string,
  parsed: Extract<UploadTargetForm, { type: "project-search" }>,
  context: SentryContext,
  usageHint: string,
): Promise<ResolvedTarget> {
  const resolution = await classifyProjectSearchTarget(parsed, {
    fuzzy: false,
  });
  if (resolution.kind === "not-found") {
    throw notPathOrProjectError(
      raw,
      usageHint,
      projectSearchNotFoundSuggestions(resolution),
    );
  }
  const resolved = await resolveProjectBoundTarget(
    parsed,
    context.cwd,
    context.commandPrefix?.slice(1).join(" ") ?? "",
    { projectSearchResolution: resolution, usageHint },
  );
  return {
    ...resolved,
    orgDisplay: resolved.org,
    projectDisplay: resolved.project,
  };
}

/**
 * Resolve the target argument of an upload command to its org and project.
 * A bare `<project>` takes its org from `SENTRY_ORG` (or an org auth token)
 * when set, instead of searching every org.
 *
 * @throws {ResolutionError} When it names no project, or a project search
 *   finds an organization or several projects
 */
async function resolveTargetArgument(
  target: UploadTargetArgument,
  context: SentryContext,
  usageHint: string,
): Promise<ResolvedTarget> {
  const { raw, parsed } = target;
  const env = resolveFromEnvVars();
  if (parsed.type === "explicit") {
    return await resolveNamedProject(raw, parsed, env, usageHint);
  }
  if (env) {
    const named = { org: env.org, project: parsed.projectSlug };
    return await resolveNamedProject(raw, named, env, usageHint);
  }
  return await searchProject(raw, parsed, context, usageHint);
}

/**
 * Positional for `[<org>/<project>] <path>...`. `func` takes one
 * {@link UploadArguments}: it reads the paths as `args.parsed.paths` (or
 * {@link requireOnePath} with `single`), and awaits `args.resolved` for the
 * org and project only when it uploads, so a dry run needs no credentials
 * and makes no lookup.
 *
 * @param options.brief - Help text for the arguments
 * @param options.usageHint - Usage for errors, e.g.
 *   `sentry debug-file upload [<org>/<project>] <path>...`
 * @param options.single - The command takes one path: its SDK param name
 *   and help. The SDK call keeps named params, `target` and this one, as the
 *   one-path tuple the command had
 * @param options.directory - The paths are directories: completes them so
 */
export function uploadArguments(options: {
  readonly brief: string;
  readonly usageHint: () => string;
  readonly single?: { readonly name: string; readonly brief: string };
  readonly directory?: boolean;
}) {
  const positional = boundArguments({
    args: [
      { name: "org/project", optional: true },
      options.single
        ? { name: options.single.name }
        : { name: "path", variadic: true },
    ],
    brief: options.brief,
    kind: options.directory ? DIRECTORY_TARGET : FILE_TARGET,
    parse: (raw) => parseUploadArguments(raw, options.single !== undefined),
    resolve: async (input, context): Promise<ResolvedTarget> => {
      const usageHint = options.usageHint();
      if (input.target) {
        const resolved = await resolveTargetArgument(
          input.target,
          context,
          usageHint,
        );
        // With one path, a second argument already makes the first the target
        if (options.single === undefined) {
          logTargetReading(input.target);
        }
        return resolved;
      }
      const resolved = await resolveOrgAndProject({
        cwd: context.cwd,
        usageHint,
      });
      if (!resolved) {
        throw new ContextError("Organization and project", usageHint);
      }
      // Not awaited: linking runs alongside the upload and never rejects.
      void saveRepositoryLink(context.cwd, resolved);
      return resolved;
    },
  });
  return options.single === undefined
    ? positional
    : withSdkParams(positional, [
        {
          name: "target",
          brief: "<org>/<project> or <project> to upload to",
        },
        options.single,
      ]);
}
