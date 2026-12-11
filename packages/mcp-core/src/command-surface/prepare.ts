/**
 * Everything a command tool call is checked against before it runs:
 * commands no MCP server can run, refused flags, the parameter schema, and
 * read-only sessions.
 * The session's organization and project are enforced by the CLI SDK's
 * target scope, which the runner gets as the call's `org` and `project`.
 */

import { UserInputError } from "../errors";
import type { CommandCatalogEntry } from "../command-catalog";
import type { ServerContext } from "../types";
import {
  API_WRITE_SKILLS,
  agentParameters,
  type CommandRuntime,
  callPermission,
  commandName,
  commandSegments,
  isInjectedFlag,
  refusedFlagReason,
} from "./commands";
import type { CommandCall } from "./types";
import { validateJsonSchema } from "./validate";

const URL_PATTERN = /^https?:\/\//i;

/**
 * Pagination keywords that need the CLI's stored cursor stack, with their
 * aliases (`last`, `previous`). Neither server keeps that stack: the CLI SDK
 * writes no local state by default.
 */
export const CURSOR_KEYWORDS = new Set(["next", "prev", "last", "previous"]);

/**
 * Runs the Xcode build script with the server's own stdio, so its output
 * would land in the stdout that carries the MCP messages.
 */
const XCODE_BUILD_PHASE = "sentry sourcemap react-native xcode";

export type SessionPolicy = {
  runtime: CommandRuntime;
  /** Refuse write and destructive calls (`--read-only`, hosted API Read). */
  readOnly: boolean;
};

/**
 * Why the session cannot run `entry` at all, or `undefined` when it can.
 * Per-call reasons (a refused flag, the method of `sentry api`) are checked
 * by {@link prepareCommandCall}.
 */
export function unavailableReason(
  entry: CommandCatalogEntry,
  policy: SessionPolicy,
): string | undefined {
  if (entry.path === XCODE_BUILD_PHASE) {
    return "its build script writes to the stdout that carries the MCP messages";
  }
  if (!entry.parameters.properties?.["flags"]?.properties?.["json"]) {
    return "it has no JSON output";
  }
  if (
    policy.readOnly &&
    entry.permission !== "read" &&
    entry.permission !== "method"
  ) {
    return "this session is read-only";
  }
  return;
}

function refuse(entry: CommandCatalogEntry, reason: string): UserInputError {
  return new UserInputError(
    `\`${commandName(entry)}\` cannot run here: ${reason}.`,
  );
}

/** The arguments of a command tool call, as its input schema accepts them. */
type CommandParams = {
  positional?: string[] | null;
  flags?: unknown;
};

/** Drop the injected `json` flag, and refuse flags the MCP does not pass through. */
function readFlags(
  entry: CommandCatalogEntry,
  rawFlags: unknown,
): Record<string, unknown> {
  if (rawFlags === undefined || rawFlags === null) {
    return {};
  }
  if (typeof rawFlags !== "object" || Array.isArray(rawFlags)) {
    throw new UserInputError(
      `Invalid arguments for \`${commandName(entry)}\`:\n- flags: must be an object`,
    );
  }
  const flags: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(rawFlags)) {
    if (isInjectedFlag(name) || value === undefined || value === null) {
      continue;
    }
    const reason = refusedFlagReason(entry, name);
    if (reason) {
      // Turning a refused boolean flag off asks for nothing.
      if (value === false) {
        continue;
      }
      throw refuse(
        entry,
        `\`--${name}\` is not available to agents, because ${reason}`,
      );
    }
    flags[name] = value;
  }
  return flags;
}

/**
 * Check a command tool call and build the call to run.
 *
 * @throws {UserInputError} When the command is unavailable, the params fail
 *   the schema, or a read-only session gets a write call
 */
export function prepareCommandCall({
  entry,
  params,
  policy,
  context,
}: {
  entry: CommandCatalogEntry;
  params: CommandParams | undefined;
  policy: SessionPolicy;
  context: ServerContext;
}): CommandCall {
  const name = commandName(entry);
  const unavailable = unavailableReason(entry, policy);
  if (unavailable) {
    throw refuse(entry, unavailable);
  }

  // `null` (some clients send it for an unset field) means none.
  const positional = params?.positional ?? undefined;
  const flags = readFlags(entry, params?.flags);
  const errors = validateJsonSchema(
    agentParameters(entry),
    positional === undefined ? { flags } : { positional, flags },
  );
  if (errors.length > 0) {
    throw new UserInputError(
      `Invalid arguments for \`${name}\`:\n${errors.map((error) => `- ${error}`).join("\n")}`,
    );
  }

  const permission = callPermission(entry, flags);
  if (policy.readOnly && permission !== "read") {
    throw refuse(
      entry,
      `this session is read-only, and this call is a ${permission} call`,
    );
  }
  // Write tools are listed only for their skills; `sentry api` is listed for
  // every skill, so its writes are checked here.
  const granted = context.grantedSkills;
  if (
    entry.permission === "method" &&
    permission !== "read" &&
    granted &&
    !API_WRITE_SKILLS.some((skill) => granted.has(skill))
  ) {
    throw refuse(
      entry,
      `this ${permission} call needs the ${API_WRITE_SKILLS.join(" or ")} skill`,
    );
  }

  // `sentry api` sends an absolute URL to that URL's own host. The CLI would
  // not send its credential there either; this says what to pass instead.
  const endpoint = positional?.at(0);
  if (
    entry.permission === "method" &&
    endpoint !== undefined &&
    // The CLI drops whitespace and line breaks around an endpoint first.
    URL_PATTERN.test(endpoint.replace(/\s+/g, ""))
  ) {
    throw refuse(
      entry,
      "an absolute URL fetches a host the caller picks. Pass the path relative to /api/0/ instead, such as `organizations/<org>/issues/`",
    );
  }

  const cursor = flags["cursor"];
  if (typeof cursor === "string" && CURSOR_KEYWORDS.has(cursor)) {
    throw new UserInputError(
      `The cursor keyword "${cursor}" needs stored pagination state, which this server does not keep. Pass the nextCursor value from the previous result instead.`,
    );
  }

  const { organizationSlug, projectSlug } = context.constraints;
  return {
    path: commandSegments(entry),
    positional: positional ?? [],
    flags: flags as CommandCall["flags"],
    ...(organizationSlug ? { org: organizationSlug } : {}),
    ...(organizationSlug && projectSlug ? { project: projectSlug } : {}),
  };
}
