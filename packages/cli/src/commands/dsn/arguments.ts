/**
 * The key the `dsn` commands take, and the update the commands that change
 * a key share. A key and its project are given in the ID grammar of
 * `id-arguments.ts`:
 *
 * - `<key>`: the project is auto-detected
 * - `<org>/<project>/<key>` or `<project>/<key>`, like other ID commands
 * - `<org>/<project> <key>`: also for a name with a slash, or unquoted words
 *
 * `<key>` is a key ID (the key's public key) or a key name; `dsn create`
 * takes the new key's name there. For the commands that change a key, a
 * public DSN, as `dsn list` prints it, stands for its key, and a value such
 * as the new name may follow the key.
 */

import type { SentryContext } from "../../context.js";
import {
  getProjectKeys,
  type ProjectDsnUpdate,
  updateProjectDsn,
} from "../../lib/api/projects.js";
import { type LazyCommand, sentry } from "../../lib/app-identity.js";
import {
  type ParsedOrgProject,
  parseOrgProjectInput,
} from "../../lib/arg-parsing.js";
import { ORG_PROJECT_TARGET } from "../../lib/completion-target.js";
import { parseDsn } from "../../lib/dsn/parser.js";
import {
  ApiError,
  ContextError,
  ResolutionError,
  ValidationError,
} from "../../lib/errors.js";
import { toDsnKeyOutput } from "../../lib/formatters/dsn.js";
import { ID_KINDS, parseIdArguments } from "../../lib/id-arguments.js";
import { logger } from "../../lib/logger.js";
import { omitUndefined } from "../../lib/omit-undefined.js";
import {
  type BoundArguments,
  boundArguments,
} from "../../lib/positional-parse.js";
import { resolveProjectBoundTarget } from "../../lib/resolve-target.js";
import { applySentryUrlContext } from "../../lib/sentry-url-parser.js";
import type { DsnKeyOutput } from "../../output-schemas/dsn.js";

/** A client key, by ID or by name. */
export type DsnKeyRef =
  | { readonly id: string; readonly name?: undefined }
  | { readonly name: string; readonly id?: undefined };

/** A parsed key and project. */
type DsnKeyInput = {
  readonly target: ParsedOrgProject;
  readonly key: DsnKeyRef;
  /** Warnings to log, such as for reversed arguments */
  readonly warnings: readonly string[];
  /** Server of a pasted Sentry URL, for `applySentryUrlContext` */
  readonly baseUrl?: string;
};

/**
 * Parse `[<org>/<project>/]<key>` without side effects.
 *
 * @param options.dsn - Whether a public DSN stands for its key
 * @throws {ContextError} When no key is given
 * @throws {ValidationError} When the target or key ID is malformed
 */
function parseDsnKeyInput(
  args: readonly string[],
  usageHint: string,
  options: { readonly dsn: boolean },
): DsnKeyInput {
  const { target, ids, name, warnings, baseUrl } = parseIdArguments(
    options.dsn
      ? args.map((arg) => parseDsn(arg.trim())?.publicKey ?? arg)
      : args,
    ID_KINDS.dsnKey,
    { usageHint, needsProject: true },
  );

  let targetArg = target;
  let key: DsnKeyRef;
  if (name === undefined) {
    const [id] = ids;
    if (id === undefined) {
      throw new ContextError("Client key ID or name", usageHint);
    }
    key = { id };
  } else if (target === undefined && name.includes("/")) {
    // A name takes the whole path, so split `<org>/<project>/<name>` and
    // `<project>/<name>` like an ID. A name with a slash goes after its
    // target as a separate argument.
    const parts = name.split("/");
    const [first = "", second = ""] = parts;
    targetArg = parts.length > 2 ? `${first}/${second}` : first;
    key = {
      name: (parts.length > 2 ? parts.slice(2).join("/") : second).trim(),
    };
    if (key.name === "") {
      throw new ValidationError(
        `Missing client key ID or name after '${targetArg}'.\nUse: ${usageHint}`,
        "positional",
      );
    }
  } else {
    key = { name: name.trim() };
  }

  const input = parseOrgProjectInput(targetArg);
  return omitUndefined({
    target: input.parsed,
    key,
    warnings,
    baseUrl: baseUrl ?? input.baseUrl,
  });
}

/**
 * The ID of the key `key` names in a project: the ID itself, or the ID of
 * the only key with that name.
 *
 * @throws {ResolutionError} When no key has the name
 * @throws {ValidationError} When several keys have the name
 */
async function resolveDsnKeyId(
  org: string,
  project: string,
  key: DsnKeyRef,
): Promise<string> {
  if (key.id !== undefined) {
    return key.id;
  }
  const matches = (await getProjectKeys(org, project)).filter(
    (candidate) => candidate.name === key.name,
  );
  const [match] = matches;
  if (match === undefined) {
    throw new ResolutionError(
      `Client key '${key.name}'`,
      `not found in ${org}/${project}`,
      sentry`dsn list ${org}/${project}`,
      ["Pass the key's ID or exact name"],
    );
  }
  if (matches.length > 1) {
    throw new ValidationError(
      `${matches.length} client keys in ${org}/${project} are named '${key.name}'. ` +
        `Pass one of their IDs instead: ${matches.map((m) => m.id).join(", ")}`,
      "positional",
    );
  }
  return match.id;
}

/** A key, the project it belongs to, and the value to set. */
export type ResolvedDsnKey<V> = {
  readonly org: string;
  readonly project: string;
  readonly key: DsnKeyRef;
  readonly value: V;
};

type ParsedDsnKey<V> = { readonly input: DsnKeyInput; readonly value: V };

/** The positionals of a `dsn` command that takes a key. */
export type DsnKeyArguments<V> = BoundArguments<
  ParsedDsnKey<V>,
  ResolvedDsnKey<V>
>;

/**
 * The positionals of a `dsn` command that takes one key:
 * `[<org>/<project>/]<key>`, then the value to set when `value` is given,
 * such as `dsn rename <key> <name>`.
 */
export function dsnKeyPositional(options: {
  /** Command path, such as "dsn rename" */
  readonly command: string;
  readonly usageHint: LazyCommand;
  readonly brief: string;
  /**
   * Whether `<key>` is the name of a key to create, so a public DSN is not
   * read as the key it stands for (`dsn create`)
   */
  readonly newKey?: boolean;
  readonly value?: {
    readonly label: string;
    /** Its placeholder in the usage line, such as `new-name` */
    readonly name: string;
    readonly parse: (raw: string) => unknown;
  };
}) {
  const { command, usageHint, value } = options;
  const parseOptions = { dsn: !options.newKey };
  return boundArguments({
    args: [
      { name: options.newKey ? "name" : "key", prefix: "org/project" },
      ...(value ? [{ name: value.name }] : []),
    ],
    brief: options.brief,
    kind: ORG_PROJECT_TARGET,
    parse: (args): ParsedDsnKey<unknown> => {
      if (value === undefined) {
        return {
          input: parseDsnKeyInput(args, usageHint(), parseOptions),
          value: undefined,
        };
      }
      if (args.length < 2) {
        throw new ContextError(value.label, usageHint(), []);
      }
      return {
        input: parseDsnKeyInput(args.slice(0, -1), usageHint(), parseOptions),
        value: value.parse(args.at(-1) ?? ""),
      };
    },
    resolve: async (
      { input, value: parsed }: ParsedDsnKey<unknown>,
      context: SentryContext,
    ): Promise<ResolvedDsnKey<unknown>> => {
      if (input.baseUrl) {
        applySentryUrlContext(input.baseUrl);
      }
      for (const warning of input.warnings) {
        logger.warn(warning);
      }
      const { org, project } = await resolveProjectBoundTarget(
        input.target,
        context.cwd,
        command,
        { usageHint: usageHint() },
      );
      return { org, project, key: input.key, value: parsed };
    },
  });
}

/**
 * Change a key's settings and return the key as Sentry saved it. Settings
 * left out of `update` stay as they are.
 *
 * @throws {ResolutionError} When the project has no such key
 * @throws {ValidationError} When several keys have the name
 */
export async function updateDsnKey(
  target: ResolvedDsnKey<unknown>,
  update: ProjectDsnUpdate,
): Promise<DsnKeyOutput> {
  const { org, project } = target;
  const keyId = await resolveDsnKeyId(org, project, target.key);
  try {
    return toDsnKeyOutput(
      await updateProjectDsn(org, project, keyId, update),
      org,
      project,
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      throw new ResolutionError(
        `Client key '${keyId}'`,
        `not found in ${org}/${project}`,
        sentry`dsn list ${org}/${project}`,
        ["Check that the key belongs to this project"],
      );
    }
    throw error;
  }
}
