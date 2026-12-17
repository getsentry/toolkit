/**
 * sentry integration add
 *
 * Connect GitHub to an organization. The CLI only asks for the install: a
 * person approves it in a browser signed in to Sentry, and Sentry links the
 * GitHub account. The CLI shows the link and waits for the result.
 */

import { isatty } from "node:tty";
import { setTimeout as sleep } from "node:timers/promises";
import type { SentryContext } from "../../context.js";
import { IntegrationAddOutputSchema } from "../../generated/output-schemas/integration.js";
import {
  createGithubInstallSession,
  getGithubInstallSession,
  type GithubInstallSession,
  type GithubInstallSessionState,
} from "../../lib/api-client.js";
import { sentry } from "../../lib/app-identity.js";
import { buildCommand } from "../../lib/command.js";
import { ORG_TARGET, textParser } from "../../lib/completion-target.js";
import { safeParseJson } from "../../lib/db/json.js";
import { detectAgent } from "../../lib/detect-agent.js";
import {
  ApiError,
  AuthError,
  ContextError,
  HostScopeError,
  isNetworkError,
  OutputError,
  RateLimitError,
  stringifyUnknown,
  TimeoutError,
  ValidationError,
} from "../../lib/errors.js";
import { formatIntegrationAdd } from "../../lib/formatters/integration.js";
import { sanitize } from "../../lib/formatters/local.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { getRemoteUrl, parseRemoteUrl } from "../../lib/git.js";
import {
  runInteractiveLogin,
  showApprovalLink,
} from "../../lib/interactive-login.js";
import { logger } from "../../lib/logger.js";
import {
  type BoundArguments,
  boundArguments,
  formatArgs,
  type PositionalArg,
} from "../../lib/positional-parse.js";
import { useAccountForOrg } from "../../lib/region.js";
import { disableResponseCache } from "../../lib/response-cache.js";
import { ensureScopesForAction } from "../../lib/scope-recovery.js";
import { getControlSiloUrl } from "../../lib/sentry-client.js";
import { normalizeOrigin } from "../../lib/sentry-urls.js";
import { buildSourceCodeIntegrationsUrl } from "../../lib/sentry-web-urls.js";
import {
  type OrgInput,
  parseOrgInput,
  resolveOrgInput,
} from "../../lib/target-positional.js";
import { isHostTrusted } from "../../lib/token-host.js";
import type { IntegrationAddOutput } from "../../output-schemas/integration.js";
import { explainIntegrationForbidden, INTEGRATIONS_SCOPE } from "./shared.js";

const ARGS: readonly PositionalArg[] = [
  { name: "provider" },
  { name: "org", optional: true },
];
const usageHint = () =>
  sentry`integration add ${formatArgs(ARGS)} --github-org <login>`;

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

/** GitHub logins. Only those of enterprise-managed users have an underscore. */
const GITHUB_LOGIN_RE = /^[a-z0-9][a-z0-9_-]{0,38}$/i;

type AddFlags = {
  readonly "github-org"?: string;
  readonly json: boolean;
  readonly fields?: string[];
};

/** The state of an install that ended. */
type FinalInstallState = GithubInstallSessionState & {
  readonly status: IntegrationAddOutput["status"];
};

/** Parsed `integration add` arguments. */
export type IntegrationAddInput = {
  /** The provider to connect; only GitHub can be added from the CLI */
  readonly provider: "github";
  /** The org to connect it to */
  readonly org: OrgInput;
};

/** The arguments of `integration add`. */
export type IntegrationAddArguments = BoundArguments<
  IntegrationAddInput,
  { readonly org: string }
>;

/**
 * Parse `<provider> [<org>/]`. Has no side effects.
 *
 * @throws {ContextError} When no provider is given
 * @throws {ValidationError} When the provider isn't `github`, the org is
 *   malformed, or there are extra arguments
 */
export function parseIntegrationAddArguments(
  args: readonly string[],
): IntegrationAddInput {
  const [provider, org, ...extra] = args;
  if (!provider?.trim()) {
    throw new ContextError("Provider", usageHint(), []);
  }
  if (provider.trim().toLowerCase() !== "github") {
    throw new ValidationError(
      `Can't add '${provider}': only github can be connected from the CLI.\n\nUsage: ${usageHint()}`,
      "provider",
    );
  }
  if (extra.length > 0) {
    throw new ValidationError(
      `Too many arguments: ${extra.join(" ")}. Expected: ${usageHint()}`,
      "positional",
    );
  }
  return { provider: "github", org: parseOrgInput(org, usageHint()) };
}

function parseGithubOrg(value: string): string {
  if (!GITHUB_LOGIN_RE.test(value)) {
    throw new ValidationError(
      `Invalid GitHub account '${value}'. Use the login of an organization or personal account, e.g. 'getsentry' from github.com/getsentry.`,
      "github-org",
    );
  }
  return value;
}

/** A remote URL on github.com, such as `git@github.com:owner/repo.git`. */
const GITHUB_REMOTE_RE = /(?:^|\/\/|@)github\.com[:/]/i;

/** The GitHub account that owns the `origin` remote, to suggest in an error. */
function originOwner(cwd: string): string | undefined {
  const url = getRemoteUrl(cwd);
  if (!(url && GITHUB_REMOTE_RE.test(url))) {
    return;
  }
  const owner = parseRemoteUrl(url)?.split("/")[0];
  return owner && GITHUB_LOGIN_RE.test(owner) ? owner : undefined;
}

/**
 * The GitHub account to connect. Always named by the caller and never guessed:
 * the approver sees this account and can't pick another one. The flag is
 * optional to the parser only so that this error can explain what to pass.
 *
 * @throws {ContextError} When `--github-org` is missing
 */
function requireGithubOrg(
  githubOrg: string | undefined,
  org: OrgInput,
  cwd: string,
): string {
  if (githubOrg) {
    return githubOrg;
  }
  const owner = originOwner(cwd);
  const command = org.org
    ? `integration add github ${org.org}/`
    : "integration add github";
  throw new ContextError(
    "GitHub account (--github-org)",
    sentry`${command} --github-org ${owner ?? "<login>"}`,
    [],
    "Pass the GitHub organization or personal account that owns the repository, " +
      (owner
        ? `such as '${owner}', the owner in this repository's origin remote. Check that it's the account you want to connect.`
        : "for example the owner in the origin remote."),
  );
}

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
function requireApprovalUrl(raw: string): string {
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
function explainCreateError(
  error: unknown,
  org: string,
  scopeMissing: boolean,
): unknown {
  if (error instanceof ApiError && error.status === 400) {
    return new ValidationError(
      `Sentry didn't accept the request to connect GitHub: ${sanitize(validationMessages(error.detail ?? error.message))}`,
      "github-org",
    );
  }
  if (error instanceof ApiError && error.status === 404) {
    return new ApiError(
      `Can't connect GitHub to '${org}' from the CLI`,
      404,
      "This isn't enabled for the organization, or the Sentry server doesn't support it yet.\n  " +
        `Connect GitHub in Sentry instead: ${buildSourceCodeIntegrationsUrl(org)}`,
      error.endpoint,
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
async function waitForInstall(
  org: string,
  session: GithubInstallSession,
): Promise<FinalInstallState> {
  // A cached `pending` would hide the result.
  disableResponseCache();
  const startedAt = performance.now();
  let delay = POLL_INTERVAL_MS;
  let failingSince: number | undefined;

  for (;;) {
    const remaining = startedAt + MAX_WAIT_MS - performance.now();
    if (remaining <= 0) {
      throw new TimeoutError(
        "Stopped waiting for GitHub to be connected, so the result is unknown",
        unknownOutcomeHint(org),
      );
    }
    // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
    await sleep(Math.min(delay, remaining));
    delay = POLL_INTERVAL_MS;

    try {
      // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
      const state = await getGithubInstallSession(org, session.id);
      failingSince = undefined;
      if (state.status !== "pending") {
        return { ...state, status: state.status };
      }
    } catch (error) {
      failingSince ??= performance.now();
      const outage = performance.now() - failingSince;
      if (!isTransient(error) || outage > MAX_OUTAGE_MS) {
        throw unknownOutcomeError(error, org);
      }
      log.debug("Could not check the install, trying again", error);
      if (error instanceof RateLimitError) {
        delay = Math.max(delay, error.retryAfterMs ?? 0);
      }
    }
  }
}

export const addCommand = buildCommand({
  docs: {
    brief: "Connect a GitHub account to an organization",
    fullDescription:
      "Connect a GitHub organization or personal account to a Sentry organization. " +
      "Name the GitHub account with --github-org: the one that owns the repository, " +
      "for example the owner in the `origin` remote. Sentry only connects that " +
      "account.\n\n" +
      "The CLI shows a link and a code, and waits while someone approves the " +
      "request in a browser signed in to " +
      "Sentry and installs the Sentry app on GitHub. Only approve if the code on " +
      "the page matches.\n\n" +
      "The link works for 30 minutes. The person who approves can be someone else, " +
      "but needs the org:integrations permission in the Sentry organization (org " +
      "owners and managers) and has to own the GitHub account.\n\n" +
      "The link and code go to stderr right away, also with --json. A coding agent " +
      "passes them on to its user. The command waits for up to 30 minutes, also in " +
      "CI or without a terminal, so run it in the background or without a timeout. " +
      "If it is stopped, the link still works: check `sentry integration list " +
      "<org>/ --fresh` before running it again.\n\n" +
      "A denied, failed, or expired request, or one that waits for a GitHub owner, " +
      "exits with code 60; `detail` says when GitHub may be connected anyway. Other " +
      "exit codes after the link is shown mean the result is unknown.\n\n" +
      "Other providers can't be added from the CLI yet.",
    examples: [
      {
        description:
          "Connect the GitHub organization or personal account that owns the repository (auto-detect Sentry org)",
        run: "integration add github --github-org my-github-org",
      },
      {
        description: "Connect it to a specific Sentry organization",
        run: "integration add github my-org/ --github-org my-github-org",
      },
      {
        description:
          "Agents: waits up to 30 minutes for a person to approve the link on stderr, so run it in the background or without a timeout",
        run: "integration add github my-org/ --github-org my-github-org --json",
      },
      {
        description:
          "If that was stopped, the link still works: after the approval, check here before adding again",
        run: "integration list my-org/ --fresh",
      },
    ],
  },
  output: {
    human: formatIntegrationAdd,
    schema: IntegrationAddOutputSchema,
  },
  parameters: {
    positional: boundArguments({
      args: ARGS,
      brief:
        "github [<org>/] - Provider to connect (only github) and Sentry organization (auto-detected if omitted)",
      kind: ORG_TARGET,
      parse: parseIntegrationAddArguments,
      resolve: async (input, context: SentryContext) => {
        const { org } = await resolveOrgInput(
          input.org,
          context.cwd,
          usageHint(),
        );
        return { org };
      },
    }),
    flags: {
      "github-org": {
        kind: "parsed",
        parse: textParser(parseGithubOrg),
        brief:
          "Required: GitHub organization or personal account to connect, the one that owns the repository",
        placeholder: "login",
        optional: true,
      },
    },
  },
  async *func(
    this: SentryContext,
    flags: AddFlags,
    target: IntegrationAddArguments,
  ) {
    const githubOrg = requireGithubOrg(
      flags["github-org"],
      target.parsed.org,
      this.cwd,
    );
    const { org } = await target.resolved;

    useAccountForOrg(org);
    const elevation = await ensureScopesForAction(
      [INTEGRATIONS_SCOPE],
      "Connecting GitHub",
      runInteractiveLogin,
    );
    if (elevation === "declined") {
      throw new AuthError(
        "invalid",
        "Authorization was not completed. GitHub was not connected.",
        { skipAutoAuth: true },
      );
    }

    let session: GithubInstallSession;
    try {
      session = await createGithubInstallSession(org, githubOrg);
    } catch (error) {
      throw explainCreateError(error, org, elevation === "unavailable");
    }
    const url = requireApprovalUrl(session.installUrl);

    const relay = detectAgent() !== undefined || !isatty(0);
    const stopListening = await showApprovalLink({
      url,
      userCode: session.userCode,
      purpose: "connect GitHub",
      relayMessage: relay
        ? `To connect the GitHub account ${githubOrg} to the Sentry organization ${org}, ask the user to open the URL below in their browser and approve the request. Give them the code too.\n` +
          "This command waits for up to 30 minutes: run it in the background or without a timeout. " +
          `If it is stopped, the link still works. After the user approves, check '${sentry`integration list ${org}/ --fresh`}' before running it again.`
        : undefined,
      notes: [
        ...(relay
          ? []
          : [
              `Approve connecting the GitHub account ${githubOrg} to the Sentry organization ${org} in your browser.`,
            ]),
        "Only approve if the code on the page matches.",
      ],
      waitingMessage: "Waiting for approval...",
      log,
    });

    let state: FinalInstallState;
    try {
      state = await waitForInstall(org, session);
    } catch (error) {
      log.fail("Stopped waiting for approval");
      throw error;
    } finally {
      stopListening();
    }

    const { status, integrationId, githubAccount, detail } = state;
    const result = {
      org,
      provider: "github",
      githubOrg,
      status,
      integrationId,
      githubAccount: githubAccount && sanitize(githubAccount),
      detail: detail && sanitize(detail),
    } satisfies IntegrationAddOutput;
    if (status !== "completed") {
      // A failed or expired install can still have connected GitHub: `detail`
      // says when.
      log.fail("The GitHub install did not complete");
      throw new OutputError(result);
    }
    log.success("GitHub connected");
    yield new CommandOutput(result);
    return;
  },
});
