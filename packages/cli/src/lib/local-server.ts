/**
 * The built-in `@local` organization: Sentry API commands read from the
 * Sentry Local daemon when their organization is `@local`, with no login.
 *
 * The daemon serves the Sentry API routes those commands call (see
 * `commands/local/sentry-api.ts`), and the project of a `@local/<project>`
 * target is a session name or ID. Requests to the daemon carry a dummy
 * token: any process can listen on the daemon's loopback port, so the
 * transport never sends a real credential there, whatever account is active
 * (see {@link localCredentialFor}).
 */

import { sentry } from "./app-identity.js";
import type { CredentialContext } from "./db/auth.js";
import { invocationState } from "./env.js";
import { CliError } from "./errors.js";
import { normalizeHttpOrigin } from "./sentry-urls.js";

/**
 * Organization that selects Sentry Local. Sentry slugs can't contain `@`, so
 * no real organization, such as one named `local`, is hidden by it.
 */
export const LOCAL_ORG = "@local";

/** Commands that read `@local`: the Local daemon serves the routes they call. */
export const LOCAL_COMMANDS: ReadonlySet<string> = new Set([
  "trace list",
  "trace view",
  "trace logs",
  "span list",
  "span view",
  "log list",
  "log view",
  "log tail",
  "issue list",
  "issue view",
  "issue events",
  "event view",
  "event list",
  "explore",
]);

/**
 * Plain fields to suggest in each dataset that `@local` serves, because it
 * computes no aggregates.
 */
export const LOCAL_EXAMPLE_FIELDS = {
  errors: ["id", "title", "timestamp"],
  spans: ["span.op", "span.description", "span.duration"],
  logs: ["timestamp", "severity", "message"],
} as const;

/** Other ways to type a command, from the CLI's route aliases. */
function spellings(command: string): string[] {
  const [group = "", verb] = command.split(" ");
  switch (verb) {
    case "list":
      return [command, `${group} ls`, `${group}s`];
    case "view":
      return [command, `${group} show`, group];
    default:
      return [command];
  }
}

const LOCAL_SPELLINGS: ReadonlySet<string> = new Set(
  [...LOCAL_COMMANDS].flatMap(spellings),
);

/** Identity of the local credential, so no response cache entry is shared. */
export const LOCAL_IDENTITY = "sentry-local";

/** The only token the CLI sends to Sentry Local. */
const LOCAL_TOKEN = "sentry-local";

/** Whether an organization slug selects Sentry Local. */
export function isLocalOrg(org: string | null | undefined): boolean {
  return org === LOCAL_ORG;
}

/** `<org>/<project>/` in front of an ID. `@local/<id>` names no project. */
export function targetPrefix(org: string, project = ""): string {
  return project ? `${org}/${project}/` : `${org}/`;
}

/**
 * {@link targetPrefix} for a hint that leaves the target out because the CLI
 * detects it. It never detects Sentry Local, so only `@local` gets one.
 */
export function localTargetPrefix(org: string, project = ""): string {
  return isLocalOrg(org) ? targetPrefix(org, project) : "";
}

/**
 * Whether a raw positional argument names a `@local/...` target, so a
 * command can run without a login.
 */
export function isLocalTargetArgument(raw: unknown): boolean {
  return typeof raw === "string" && raw.startsWith(`${LOCAL_ORG}/`);
}

/** What to know about the issues of `@local`, for the hint of commands that show them. */
export const LOCAL_ISSUES_NOTE =
  "Sentry Local groups events itself, so its issues can differ from Sentry's. Counts and dates cover only the events the session still holds.";

/** What this invocation knows of Sentry Local. */
const state = invocationState<{
  /** Origin of the daemon it resolved. */
  origin: string | undefined;
  /** The running command, as typed after the program name. */
  command: string | undefined;
}>(() => ({ origin: undefined, command: undefined }));

/**
 * A `@local` argument, but not the npm package version `@local/<name>@1.0.0`,
 * which is a valid release version.
 */
const LOCAL_ARGUMENT_RE = /^@local(?:\/(?![^/@]+@)|$)/;

/**
 * Whether `raw`, an argument that takes an organization, names `@local` in a
 * command that doesn't read it.
 *
 * @param command - Command path as typed, without the program name
 */
export function isRefusedLocalArgument(
  command: string | undefined,
  raw: unknown,
): boolean {
  return (
    command !== undefined &&
    !LOCAL_SPELLINGS.has(command) &&
    typeof raw === "string" &&
    LOCAL_ARGUMENT_RE.test(raw)
  );
}

/**
 * Remember the running command, and refuse it when one of `targets` names
 * `@local` and the command doesn't read it.
 *
 * @param command - Command path as typed, without the program name
 * @param targets - Raw arguments that take an organization
 * @throws {CliError} When the command isn't one of {@link LOCAL_COMMANDS}
 */
export function enterCommand(
  command: string | undefined,
  targets: readonly unknown[],
): void {
  state().command = command;
  if (targets.some((raw) => isRefusedLocalArgument(command, raw))) {
    assertLocalCommand();
  }
}

/**
 * Refuse organization `@local` in a command that doesn't read it, before any
 * request.
 *
 * @throws {CliError} When the command isn't one of {@link LOCAL_COMMANDS}
 */
export function assertLocalCommand(): void {
  const { command } = state();
  if (command === undefined || LOCAL_SPELLINGS.has(command)) {
    return;
  }
  throw new CliError(
    `'${sentry`${command}`}' is not available on Sentry Local (organization '${LOCAL_ORG}').\n\n` +
      `Commands that read '${LOCAL_ORG}': ${[...LOCAL_COMMANDS].join(", ")}.`,
  );
}

/** Finds the running daemon's base URL; the CLI registers it (`sentry-cli.ts`). */
type LocalServerLocator = () => Promise<string | undefined>;

let locator: LocalServerLocator | undefined;

/**
 * Register how to find the running daemon. Only the `sentry` CLI does, so the
 * daemon's modules stay out of the MCP server bundle, where organization
 * `@local` is not available.
 */
export function setLocalServerLocator(locate: LocalServerLocator): void {
  locator = locate;
}

/**
 * The running daemon's base URL, which the transport then treats as Sentry
 * Local. Discovery only accepts a loopback host.
 *
 * @throws {CliError} When organization `@local` is not available, the command
 *   doesn't read it, or no daemon is running
 */
export async function resolveLocalServerUrl(): Promise<string> {
  assertLocalCommand();
  if (!locator) {
    throw new CliError(
      "Organization '@local' is only available in the Sentry CLI.",
    );
  }
  const url = await locator();
  if (!url) {
    throw new CliError(
      "Sentry Local isn't running, so organization '@local' has no data.\n\n" +
        "Capture telemetry into a session first:\n" +
        `  ${sentry`local run --session <name> -- <command>`}`,
    );
  }
  state().origin = normalizeHttpOrigin(url);
  return url;
}

/** Whether a request goes to the Sentry Local daemon this invocation resolved. */
export function isLocalServerRequest(url: string): boolean {
  const { origin } = state();
  return origin !== undefined && normalizeHttpOrigin(url) === origin;
}

/**
 * The credential for a Sentry Local request: a dummy token scoped to the
 * daemon's origin, so it passes the host-scope guard there and nowhere else.
 * The transport uses it for every request to the daemon, before it looks at
 * stored or environment credentials.
 */
export function localCredentialFor(url: string): CredentialContext {
  return Object.freeze({
    token: LOCAL_TOKEN,
    host: normalizeHttpOrigin(url) ?? "",
    identity: LOCAL_IDENTITY,
    source: "local",
    refreshable: false,
  });
}

/** @internal Test-only. */
export function resetLocalServerForTesting(): void {
  state().origin = undefined;
  state().command = undefined;
}
