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
  "span list",
]);

/** Identity of the local credential, so no response cache entry is shared. */
export const LOCAL_IDENTITY = "sentry-local";

/** The only token the CLI sends to Sentry Local. */
const LOCAL_TOKEN = "sentry-local";

/** Whether an organization slug selects Sentry Local. */
export function isLocalOrg(org: string | undefined): boolean {
  return org === LOCAL_ORG;
}

/**
 * Whether a raw positional argument names a `@local/...` target, so a
 * command can run without a login.
 */
export function isLocalTargetArgument(raw: unknown): boolean {
  return typeof raw === "string" && raw.startsWith(`${LOCAL_ORG}/`);
}

/** Origin of the daemon this invocation resolved, if any. */
const state = invocationState<{ origin: string | undefined }>(() => ({
  origin: undefined,
}));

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
 * @throws {CliError} When organization `@local` is not available or no
 *   daemon is running
 */
export async function resolveLocalServerUrl(): Promise<string> {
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
}
