/**
 * The steps of a GitHub install that a person approves in the browser: check
 * the link Sentry returned, explain a refusal, and wait for the result.
 */

import {
  getGithubInstallSession,
  type GithubInstallSession,
  type GithubInstallSessionState,
} from "../../lib/api-client.js";
import { sentry } from "../../lib/app-identity.js";
import { safeParseJson } from "../../lib/db/json.js";
import {
  ApiError,
  explainApiError,
  HostScopeError,
  isNetworkError,
  stringifyUnknown,
  TimeoutError,
  ValidationError,
} from "../../lib/errors.js";
import { sanitize } from "../../lib/formatters/local.js";
import { logger } from "../../lib/logger.js";
import { poll } from "../../lib/polling.js";
import { disableResponseCache } from "../../lib/response-cache.js";
import { getControlSiloUrl } from "../../lib/sentry-client.js";
import { normalizeOrigin } from "../../lib/sentry-urls.js";
import { buildSourceCodeIntegrationsUrl } from "../../lib/sentry-web-urls.js";
import { isHostTrusted } from "../../lib/token-host.js";
import type { IntegrationAddOutput } from "../../output-schemas/integration.js";
import { explainIntegrationForbidden } from "./shared.js";

const log = logger.withTag("integration.add");

/** Time between two looks at the session. */
const POLL_INTERVAL_MS = 3000;

/**
 * How long polling may keep failing before the command gives up. The approval
 * happens in the browser, so a short outage here must not end the wait.
 */
const MAX_OUTAGE_MS = 120_000;

/**
 * When to stop if the server never ends the install. Links work for 30
 * minutes, and the server still answers for 10 minutes after that.
 */
const MAX_WAIT_MS = 35 * 60_000;

/** The state of an install that ended. */
export type FinalInstallState = GithubInstallSessionState & {
  readonly status: IntegrationAddOutput["status"];
};

/** Path of an approval page, below the server's base path. */
const INSTALL_PATH_RE =
  /^\/extensions\/github\/install-sessions\/[A-Za-z0-9_-]+\/$/;

/**
 * The approval page's URL, checked to be that page on the Sentry server in
 * use, so a tampered response can't send the user anywhere else.
 *
 * @throws {HostScopeError} When the URL isn't http(s), is on another host, or
 *   isn't an approval page
 */
export function requireApprovalUrl(raw: string): string {
  const sentryUrl = getControlSiloUrl();
  if (!isHostTrusted(raw, sentryUrl)) {
    throw new HostScopeError(
      `Sentry returned an approval link for ${normalizeOrigin(raw) ?? "an invalid URL"}, not for ${sentryUrl}. ` +
        "Refusing to open it.\n" +
        "On a self-hosted server, check that its configured URL (system.url-prefix) is the one the CLI uses.",
    );
  }
  const url = new URL(raw);
  // SENTRY_URL may carry the path a self-hosted server is installed under.
  const basePath = new URL(sentryUrl).pathname.replace(/\/+$/, "");
  const isApprovalPage =
    url.pathname.startsWith(basePath) &&
    INSTALL_PATH_RE.test(url.pathname.slice(basePath.length)) &&
    !url.search &&
    !url.hash;
  if (!isApprovalPage) {
    throw new HostScopeError(
      `Sentry returned a link on ${url.origin} that is not a GitHub approval page. Refusing to open it.`,
    );
  }
  return url.href;
}

/** The messages in a 400's body, which lists them by field: `{"githubOrg": ["..."]}`. */
function validationMessages(detail: string): string {
  // Not an object when the server sent a plain message.
  const body = safeParseJson(
    detail,
    (value): value is object => typeof value === "object" && value !== null,
  );
  const messages = body ? Object.values(body).flat() : [];
  if (messages.length > 0 && messages.every((m) => typeof m === "string")) {
    return messages.join(" ");
  }
  return detail;
}

/** Explain why Sentry didn't start the install. */
export function explainCreateError(
  error: unknown,
  org: string,
  scopeMissing: boolean,
): unknown {
  if (error instanceof ApiError && error.status === 400) {
    return new ValidationError(
      `Sentry didn't accept the request to connect GitHub: ${sanitize(validationMessages(error.detail ?? error.message))}`,
      "account",
    );
  }
  if (error instanceof ApiError && error.status === 404) {
    return explainApiError(
      error,
      `Can't connect GitHub to '${org}' from the CLI`,
      "This isn't enabled for the organization, or the Sentry server doesn't support it yet.\n  " +
        `Connect GitHub in Sentry instead: ${buildSourceCodeIntegrationsUrl(org)}`,
    );
  }
  return explainIntegrationForbidden(error, {
    summary: "Not allowed to connect GitHub",
    action: "Connecting GitHub",
    promptlessFlags: "--json",
    scopeMissing,
  });
}

/**
 * Whether polling can go on after `error`: no response (status 0), a 2xx the
 * CLI can't read (a proxy's page), 429, 5xx, or a timeout.
 */
function isTransient(error: unknown): boolean {
  if (error instanceof ApiError) {
    const { status } = error;
    return status < 300 || status === 429 || status >= 500;
  }
  return isNetworkError(error) || error instanceof TimeoutError;
}

/** What to do when the CLI stopped waiting without learning the result. */
function unknownOutcomeHint(org: string): string {
  return (
    "GitHub may be connected already, and the link may still work.\n  " +
    `Check '${sentry`integration list ${org}/ --fresh`}' before running this command again.`
  );
}

/**
 * Wrap an error that ended the polling. The result is never an `AuthError` or
 * a 401/403: those make the CLI log in and run the whole command again, which
 * would start a second install while the first link still works.
 */
function unknownOutcomeError(cause: unknown, org: string): ApiError {
  const reason = sanitize(stringifyUnknown(cause));
  const error = new ApiError(
    "Stopped waiting for GitHub to be connected, so the result is unknown",
    0,
    `${reason}\n  ${unknownOutcomeHint(org)}`,
  );
  error.cause = cause;
  return error;
}

/**
 * Poll the session until the server says how the install ended. Only the
 * server decides that a link expired: this machine's clock can be wrong, and
 * an outage says nothing about the install.
 *
 * @throws {ApiError} When polling fails for good, see {@link unknownOutcomeError}
 * @throws {TimeoutError} When the server still says `pending` after {@link MAX_WAIT_MS}
 */
export async function waitForInstall(
  org: string,
  session: GithubInstallSession,
): Promise<FinalInstallState> {
  // A cached `pending` would hide the result.
  disableResponseCache();
  let failingSince: number | undefined;

  const state = await poll({
    fetchState: async () => {
      const current = await getGithubInstallSession(org, session.id);
      failingSince = undefined;
      const { status } = current;
      return status === "pending" ? null : { ...current, status };
    },
    onError: (error) => {
      failingSince ??= performance.now();
      const outage = performance.now() - failingSince;
      if (!isTransient(error) || outage > MAX_OUTAGE_MS) {
        throw unknownOutcomeError(error, org);
      }
      log.debug("Could not check the install, trying again", error);
    },
    shouldStop: () => true,
    pollIntervalMs: POLL_INTERVAL_MS,
    timeoutMs: MAX_WAIT_MS,
    timeoutMessage:
      "Stopped waiting for GitHub to be connected, so the result is unknown",
    timeoutHint: unknownOutcomeHint(org),
  });
  return state;
}
