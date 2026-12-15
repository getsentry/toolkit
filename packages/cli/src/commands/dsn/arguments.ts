/**
 * The positionals of `dsn create` and `dsn edit`: a client key's name (or,
 * for `edit`, its ID) and the project it belongs to, in the ID grammar of
 * `id-arguments.ts`:
 *
 * - `<key>`: the project is auto-detected
 * - `<org>/<project>/<key>` or `<project>/<key>`, like other ID commands
 * - `<org>/<project> <key>`: also for a name with a slash, or unquoted words
 *
 * `<key>` is a key ID (the key's public key) or a key name. For `dsn edit`,
 * a public DSN, as `dsn list` prints it, stands for its key.
 */

import { getProjectKeys } from "../../lib/api/projects.js";
import { sentry } from "../../lib/app-identity.js";
import {
  type ParsedOrgProject,
  parseOrgProjectInput,
} from "../../lib/arg-parsing.js";
import { parseDsn } from "../../lib/dsn/parser.js";
import {
  ContextError,
  ResolutionError,
  ValidationError,
} from "../../lib/errors.js";
import { ID_KINDS, parseIdArguments } from "../../lib/id-arguments.js";
import { omitUndefined } from "../../lib/omit-undefined.js";

/** A client key, by ID or by name. */
export type DsnKeyRef =
  | { readonly id: string; readonly name?: undefined }
  | { readonly name: string; readonly id?: undefined };

/** Parsed `dsn create` or `dsn edit` positionals. */
export type DsnKeyInput = {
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
 * @param options.dsn - Whether a public DSN stands for its key (`dsn edit`)
 * @throws {ContextError} When no key is given
 * @throws {ValidationError} When the target or key ID is malformed
 */
export function parseDsnKeyInput(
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
export async function resolveDsnKeyId(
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
