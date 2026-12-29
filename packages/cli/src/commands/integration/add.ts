/**
 * sentry integration add
 *
 * Connect GitHub to an organization. The CLI only asks for the install: a
 * person approves it in a browser signed in to Sentry, and Sentry links the
 * GitHub account. The CLI shows the link and waits for the result.
 */

import { isatty } from "node:tty";
import type { SentryContext } from "../../context.js";
import { IntegrationAddOutputSchema } from "../../generated/output-schemas/integration.js";
import {
  createGithubInstallSession,
  type GithubInstallSession,
} from "../../lib/api-client.js";
import { sentry } from "../../lib/app-identity.js";
import { buildCommand } from "../../lib/command.js";
import { ORG_TARGET } from "../../lib/completion-target.js";
import { detectAgent } from "../../lib/detect-agent.js";
import {
  AuthError,
  ContextError,
  OutputError,
  ValidationError,
} from "../../lib/errors.js";
import { formatIntegrationAdd } from "../../lib/formatters/integration.js";
import { sanitize } from "../../lib/formatters/local.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { getRemoteHost, getRemoteUrl, parseRemoteUrl } from "../../lib/git.js";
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
import { ensureScopesForAction } from "../../lib/scope-recovery.js";
import {
  type OrgInput,
  parseOrgInput,
  resolveOrgInput,
} from "../../lib/target-positional.js";
import type { IntegrationAddOutput } from "../../output-schemas/integration.js";
import {
  explainCreateError,
  type FinalInstallState,
  requireApprovalUrl,
  waitForInstall,
} from "./github-install.js";
import { INTEGRATIONS_SCOPE } from "./shared.js";

const ARGS: readonly PositionalArg[] = [
  { name: "provider" },
  { name: "org/", optional: true },
  { name: "account" },
];
const usageHint = () => sentry`integration add ${formatArgs(ARGS)}`;

const log = logger.withTag("integration.add");

/** GitHub logins. Only those of enterprise-managed users have an underscore. */
const GITHUB_LOGIN_RE = /^[a-z0-9][a-z0-9_-]{0,38}$/i;

type AddFlags = {
  readonly json: boolean;
  readonly fields?: string[];
};

/** Parsed `integration add` arguments. */
export type IntegrationAddInput = {
  /** The provider to connect; only GitHub can be added from the CLI */
  readonly provider: "github";
  /** The org to connect it to */
  readonly org: OrgInput;
  /** The GitHub account to connect; missing only to explain what to pass */
  readonly account?: string;
};

/** The arguments of `integration add`. */
export type IntegrationAddArguments = BoundArguments<
  IntegrationAddInput,
  { readonly org: string }
>;

/**
 * Parse `<provider> [<org>/] <account>`. Has no side effects. The trailing
 * slash tells a lone org from a lone account.
 *
 * @throws {ContextError} When no provider is given
 * @throws {ValidationError} When the provider isn't `github`, the org or
 *   account is malformed, or there are extra arguments
 */
export function parseIntegrationAddArguments(
  args: readonly string[],
): IntegrationAddInput {
  const [provider, ...rest] = args;
  if (!provider?.trim()) {
    throw new ContextError("Provider", usageHint(), []);
  }
  if (provider.trim().toLowerCase() !== "github") {
    throw new ValidationError(
      `Can't add '${provider}': only github can be connected from the CLI.\n\nUsage: ${usageHint()}`,
      "provider",
    );
  }
  if (rest.length > 2) {
    throw new ValidationError(
      `Too many arguments: ${rest.slice(2).join(" ")}. Expected: ${usageHint()}`,
      "positional",
    );
  }
  const hasOrg = rest.length === 2 || rest[0]?.trim().endsWith("/");
  const [org, account] = hasOrg ? rest : [undefined, rest[0]];
  return {
    provider: "github",
    org: parseOrgInput(org, usageHint()),
    ...(account?.trim() && { account: parseGithubLogin(account.trim()) }),
  };
}

function parseGithubLogin(value: string): string {
  if (!GITHUB_LOGIN_RE.test(value)) {
    throw new ValidationError(
      `Invalid GitHub account '${value}'. Use the login of an organization or personal account, e.g. 'getsentry' from github.com/getsentry.\n\nUsage: ${usageHint()}`,
      "account",
    );
  }
  return value;
}

/** The GitHub account that owns the `origin` remote, to suggest in an error. */
function originOwner(cwd: string): string | undefined {
  const url = getRemoteUrl(cwd);
  if (!url || getRemoteHost(url) !== "github.com") {
    return;
  }
  const owner = parseRemoteUrl(url)?.split("/")[0];
  return owner && GITHUB_LOGIN_RE.test(owner) ? owner : undefined;
}

/**
 * The GitHub account to connect. Always named by the caller and never guessed:
 * the approver sees this account and can't pick another one.
 *
 * @throws {ContextError} When the account is missing
 */
function requireAccount(input: IntegrationAddInput, cwd: string): string {
  if (input.account) {
    return input.account;
  }
  const owner = originOwner(cwd);
  const org = input.org.org ? `${input.org.org}/ ` : "";
  throw new ContextError(
    "GitHub account",
    sentry`integration add github ${org}${owner ?? "<account>"}`,
    [],
    "Pass the GitHub organization or personal account that owns the repository, " +
      (owner
        ? `such as '${owner}', the owner in this repository's origin remote. Check that it's the account you want to connect.`
        : "for example the owner in the origin remote."),
  );
}

export const addCommand = buildCommand({
  docs: {
    brief: "Connect a GitHub account to an organization",
    fullDescription:
      "Connect a GitHub organization or personal account to a Sentry organization. " +
      "Name the account that owns the repository, for example the owner in the " +
      "`origin` remote. Sentry connects no other account.\n\n" +
      "The CLI shows a link and a code on stderr, and waits while someone approves " +
      "the request in a browser signed in to Sentry and installs the Sentry app on " +
      "GitHub. That person can be someone else, but has to own the GitHub account " +
      "and be an owner or manager of the Sentry organization. Only approve if the " +
      "code on the page matches.\n\n" +
      "The link works for 30 minutes, and the command waits that long, also in CI. " +
      "Stopping the command doesn't cancel the link.\n\n" +
      "An install that doesn't complete exits with code 60. Any other error after " +
      "the link is shown means the result is unknown.",
    examples: [
      {
        description:
          "Connect the GitHub organization or personal account that owns the repository (auto-detect Sentry org)",
        run: "integration add github my-github-org",
      },
      {
        description: "Connect it to a specific Sentry organization",
        run: "integration add github my-org/ my-github-org",
      },
      {
        description:
          "Agents: waits up to 30 minutes for a person to approve the link on stderr, so run it in the background or without a timeout",
        run: "integration add github my-org/ my-github-org --json",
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
        "github [<org>/] <account> - Provider to connect (only github), Sentry organization with a trailing slash (auto-detected if omitted), and GitHub organization or personal account",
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
  },
  async *func(
    this: SentryContext,
    _flags: AddFlags,
    target: IntegrationAddArguments,
  ) {
    const account = requireAccount(target.parsed, this.cwd);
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
      session = await createGithubInstallSession(org, account);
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
        ? `To connect the GitHub account ${account} to the Sentry organization ${org}, ask the user to open the URL below in their browser and approve the request. Give them the code too.\n` +
          "This command waits for up to 30 minutes: run it in the background or without a timeout. " +
          `If it is stopped, the link still works. After the user approves, check '${sentry`integration list ${org}/ --fresh`}' before running it again.`
        : undefined,
      notes: [
        ...(relay
          ? []
          : [
              `Approve connecting the GitHub account ${account} to the Sentry organization ${org} in your browser.`,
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
      account,
      status,
      integrationId,
      connectedAccount: githubAccount && sanitize(githubAccount),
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
