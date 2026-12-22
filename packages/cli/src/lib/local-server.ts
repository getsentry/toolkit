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

import generatedLocalCommands from "../generated/local-commands.json" with { type: "json" };
import { sentry } from "./app-identity.js";
import type { CredentialContext } from "./db/auth.js";
import { invocationState } from "./env.js";
import { CliError, ResolutionError, ValidationError } from "./errors.js";
import type { MissingResource, OrgServer } from "./org-server.js";
import { normalizeHttpOrigin } from "./sentry-urls.js";
import { shellQuote } from "./utils.js";

/**
 * Organization that selects Sentry Local. Sentry slugs can't contain `@`, so
 * no real organization, such as one named `local`, is hidden by it.
 */
export const LOCAL_ORG = "@local";

/**
 * Commands that read `@local`, to name in errors. Each one declares it with
 * `supportsLocal` in `buildCommand`, and `script/generate-local-commands.ts`
 * collects them, because this module can't load the commands.
 */
export const LOCAL_COMMANDS: readonly string[] = generatedLocalCommands;

/** {@link OrgServer.plainFields} of the datasets that `@local` serves. */
export const LOCAL_PLAIN_FIELDS = {
  errors: ["id", "title", "timestamp"],
  spans: ["span.op", "span.description", "span.duration"],
  logs: ["timestamp", "severity", "message"],
} as const;

/** Identity of the local credential, so no response cache entry is shared. */
export const LOCAL_IDENTITY = "sentry-local";

/** The only token the CLI sends to Sentry Local. */
const LOCAL_TOKEN = "sentry-local";

/**
 * What a session name can't have to be read as `@local/<name>`: a leading `@`
 * (a selector), characters that end a URL path, or ones a quoted search value
 * can't hold.
 */
const UNREADABLE_SESSION_RE = /^@|[%?#"\\\p{Cc}]/u;

/** Whether `@local/<name>` reads the session, or only its ID does. */
export function canNameLocalSession(name: string): boolean {
  return !UNREADABLE_SESSION_RE.test(name);
}

/**
 * The session of a `@local/<session>` target. `local run --session` takes any
 * text, so it is not checked like a slug.
 *
 * @returns `undefined` for any other target, and for `@local/`
 * @throws {ValidationError} When only the session's ID can name it
 */
export function localSessionOf(target: string): string | undefined {
  if (!isLocalTargetArgument(target)) {
    return;
  }
  const session = target.slice(LOCAL_ORG.length + 1).trim();
  const [bad] = UNREADABLE_SESSION_RE.exec(session) ?? [];
  if (bad !== undefined) {
    const reason = bad === "@" ? "starts with" : "contains";
    throw new ValidationError(
      `Can't select the Sentry Local session '${session}' by name: it ${reason} '${bad}'.\n` +
        `  Use its ID, from: ${sentry`local session list`}`,
      "session",
    );
  }
  return session || undefined;
}

/**
 * An argument that names several IDs: it ends in a hex ID, or starts and ends
 * with a numeric one (`@local/1 2`, but not the session `@local/build 12`).
 */
const SEVERAL_IDS_RE = /\s[\da-f-]{32,36}$|^\S+\/\d+\s(?:.*\s)?\d+$/i;

/**
 * Whether an argument is one `@local/<session>` target, maybe with an ID in
 * its path, whose session name has spaces, rather than several pasted IDs.
 */
export function hasSpacedLocalSession(arg: string): boolean {
  const text = arg.trim();
  return (
    isLocalTargetArgument(text) &&
    /^\S+ .*$/.test(text) &&
    !text.includes(` ${LOCAL_ORG}/`) &&
    !SEVERAL_IDS_RE.test(text)
  );
}

/**
 * A target, or a target with an ID, to print in a command. A session name may
 * have spaces or characters the shell reads, so such a `@local` target is
 * quoted.
 */
export function targetInHint(target: string): string {
  return isLocalTargetArgument(target) && /[^\p{L}\p{N}_@/.:<>-]/u.test(target)
    ? shellQuote(target)
    : target;
}

/** `<org>/<project>/` in front of an ID. `@local/<id>` names no project. */
export function targetPrefix(org: string, project = ""): string {
  return project ? `${org}/${project}/` : `${org}/`;
}

/**
 * Whether a raw positional argument names a `@local/...` target, so a
 * command can run without a login.
 */
export function isLocalTargetArgument(raw: unknown): boolean {
  return typeof raw === "string" && raw.startsWith(`${LOCAL_ORG}/`);
}

/** What this invocation knows of Sentry Local. */
const state = invocationState<{
  /** Origin of the daemon it resolved. */
  origin: string | undefined;
  /** The running command, as typed, when it doesn't read `@local`. */
  refusing: string | undefined;
}>(() => ({ origin: undefined, refusing: undefined }));

/**
 * A `@local` argument, but not the npm package version `@local/<name>@1.0.0`,
 * which is a valid release version.
 */
const LOCAL_ARGUMENT_RE = /^@local(?:\/(?![^/@]+@)|$)/;

/** Whether `raw`, an argument that takes an organization, names `@local`. */
export function namesLocal(raw: unknown): boolean {
  return typeof raw === "string" && LOCAL_ARGUMENT_RE.test(raw);
}

/**
 * Remember whether the running command reads `@local`, and refuse it when it
 * doesn't and one of `targets` names `@local`.
 *
 * @param refusing - Command path as typed, without the program name, or
 *   `undefined` for a command that declares `supportsLocal`
 * @param targets - Raw arguments that take an organization
 * @throws {CliError} When the command doesn't declare `supportsLocal`
 */
export function enterCommand(
  refusing: string | undefined,
  targets: readonly unknown[],
): void {
  state().refusing = refusing;
  refuseLocal(targets);
}

/**
 * {@link assertLocalCommand} when one of `targets`, values that name an
 * organization, names `@local`.
 */
export function refuseLocal(targets: readonly unknown[]): void {
  if (targets.some(namesLocal)) {
    assertLocalCommand();
  }
}

/**
 * Refuse organization `@local` in a command that doesn't read it, before any
 * request.
 *
 * @throws {CliError} When the command doesn't declare `supportsLocal`
 */
export function assertLocalCommand(): void {
  const { refusing } = state();
  if (refusing === undefined) {
    return;
  }
  throw new CliError(
    `'${sentry`${refusing}`}' is not available on Sentry Local (organization '${LOCAL_ORG}').\n\n` +
      `Commands that read '${LOCAL_ORG}': ${LOCAL_COMMANDS.join(", ")}.`,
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

/** The error for what a session doesn't have, with the command that lists it. */
function missing(org: string, resource: MissingResource): ResolutionError {
  switch (resource.kind) {
    case "project":
      return new ResolutionError(
        `Local session '${resource.project}'`,
        "not found",
        sentry`local session list`,
      );
    case "event": {
      const { id, project } = resource;
      const target = targetInHint(`${org}/${project || "<session>"}`);
      return new ResolutionError(
        `Event '${id}'`,
        project
          ? `not found in ${org}/${project}`
          : "not found in Sentry Local",
        sentry`explore ${target} -F id -F title -F timestamp`,
      );
    }
    case "issue":
      return new ResolutionError(
        `Issue '${resource.argument}'`,
        "not found in Sentry Local",
        sentry`issue list ${org}/<session>`,
        [
          `Name an issue by the ID in that list, or the newest session's latest one: ${org}/@latest`,
        ],
      );
    case "selector": {
      const { selector, project } = resource;
      return new ResolutionError(
        `Selector '${selector}'`,
        `found no errors in ${project ? `session '${project}'` : "the newest session"}`,
        sentry`issue list ${org}/<session>`,
        [],
      );
    }
    default: {
      const unhandled: never = resource;
      return unhandled;
    }
  }
}

/** Sentry Local, as the server of organization `@local`. */
export const LOCAL_SERVER: OrgServer = {
  resolveUrl: resolveLocalServerUrl,
  webUrl: () => {
    const { origin } = state();
    if (!origin) {
      throw new CliError("Sentry Local was not found before linking to it.");
    }
    return origin;
  },
  numericProjectIds: false,
  // The newest open session, or for an ID the session that has it.
  projectOptional: true,
  // Each process sends its logs in batches, on its own schedule.
  logsInOrder: false,
  sharesEvents: false,
  sentryIssues: false,
  issuesNote:
    "Sentry Local groups events itself, so its issues can differ from Sentry's. Counts and dates cover only the events the session still holds.",
  plainFields: LOCAL_PLAIN_FIELDS,
  missing,
};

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
  state().refusing = undefined;
}
