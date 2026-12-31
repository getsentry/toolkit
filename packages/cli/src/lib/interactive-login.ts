/**
 * Interactive Login Flow
 *
 * Reusable OAuth device flow with UI for interactive terminals.
 * Used by both the `auth login` command and auto-auth in bin.ts.
 */

import type { InferOutput } from "valibot";
import type { AuthLoginOutputSchema } from "../output-schemas/auth.js";
import { openBrowser } from "./browser.js";
import { setupCopyKeyListener } from "./clipboard.js";
import { getAccountRow } from "./db/accounts.js";
import { getDbPath } from "./db/index.js";
import { clearUserInfo, setUserInfo } from "./db/user.js";
import { formatError, ValidationError } from "./errors.js";
import { renderInlineMarkdown } from "./formatters/markdown.js";
import { logger, parseLogLevel, printLine } from "./logger.js";
import { completeOAuthFlow, performDeviceFlow } from "./oauth.js";
import { generateQRCode } from "./qrcode.js";
import { reportCliError } from "./error-reporting.js";

const log = logger.withTag("auth.login");

/** Structured result returned on successful authentication. */
export type LoginResult = InferOutput<typeof AuthLoginOutputSchema>;

/**
 * Build a clean user object for {@link LoginResult}, omitting falsy
 * fields (null, undefined, empty string) so they don't leak into output.
 *
 * Empty-string names/emails are semantically absent for display purposes.
 */
export function toLoginUser(user: {
  id: string;
  name?: string | null | undefined;
  email?: string | null | undefined;
  username?: string | null | undefined;
}): NonNullable<LoginResult["user"]> {
  return Object.fromEntries(
    Object.entries(user).filter(([k, v]) => k === "id" || Boolean(v)),
  );
}

/** Options for the interactive login flow */
export type InteractiveLoginOptions = {
  /** Timeout for OAuth flow in milliseconds (default: 900000 = 15 minutes) */
  timeout?: number;
  /**
   * Space-joined OAuth scope string to request. When omitted, the device flow
   * requests the full default scope set. Build via `resolveOAuthScopeString`.
   */
  scope?: string | undefined;
  /**
   * Store the login as a new account instead of replacing the active
   * account's credentials (see {@link completeOAuthFlow}). Default: false.
   */
  newAccount?: boolean;
  /**
   * Only accept a login as this email. It is sent as the device flow's
   * `login_hint`, so Sentry refuses approval from another signed-in user.
   * Servers that ignore the hint let the browser's user approve, so the
   * token is checked here too: a mismatching token is discarded, not stored.
   */
  expectedEmail?: string | undefined;
  /** Ask the agent to relay the approval URL and code to the user. */
  relayDeviceCode?: boolean;
  /**
   * Re-authorize this stored account in place instead of the active one
   * (scope recovery for the account an invocation picked for its target
   * org). The login must be approved as that account's user; a different
   * user's token is discarded, not stored.
   */
  accountId?: string;
};

/**
 * Refuse a device-flow login that was approved as a different user than
 * the one the user asked for with `sentry auth login <email>`.
 *
 * @throws {ValidationError} when the approving user's email differs
 */
export function assertExpectedLoginEmail(
  expectedEmail: string | undefined,
  actualEmail: string | null | undefined,
): void {
  if (!expectedEmail) {
    return;
  }
  if (!actualEmail) {
    log.warn(
      `Could not confirm the login is for ${expectedEmail}: the server did not report an email.`,
    );
    return;
  }
  if (actualEmail.trim().toLowerCase() !== expectedEmail.trim().toLowerCase()) {
    throw new ValidationError(
      `Signed in as ${actualEmail}, not ${expectedEmail}. Nothing was saved.\n\n` +
        `Sentry authorizes whichever user is signed in to the browser. Sign in as ${expectedEmail} ` +
        "there (or use a private window) and run the command again.",
    );
  }
}

/**
 * Refuse re-authorizing a stored account as a different user: its token
 * would be stored under that account, and recording the user would then
 * fold away the other user's own account.
 *
 * @throws {ValidationError} when the approving user isn't the account's
 *   user, or either identity is unknown
 */
export function assertReauthorizingSameUser(
  accountId: string | undefined,
  user: { id: string; email?: string | null } | undefined,
): void {
  if (!accountId) {
    return;
  }
  const account = getAccountRow(accountId);
  if (account?.user_id && user?.id === account.user_id) {
    return;
  }
  const expected = account?.email ?? account?.username ?? "the account in use";
  const actual = user?.email
    ? `Signed in as ${user.email}, not ${expected}`
    : `Could not confirm the login is for ${expected}`;
  throw new ValidationError(
    `${actual}. Nothing was saved.\n\n` +
      `Sentry authorizes whichever user is signed in to the browser. Sign in as ${expected} ` +
      "there (or use a private window) and run the command again.",
  );
}

/**
 * Build the user-facing display lines for the device flow verification step.
 *
 * Shows the complete verification URL (with embedded user code) so it works
 * in environments where the browser can't auto-open (SSH, CI, etc.).
 * Uses `renderInlineMarkdown()` for styled output that respects `NO_COLOR`.
 *
 * Extracted from the `onUserCode` callback for testability.
 *
 * @param link.userCode - Code the page shows too (e.g., "ABCD-EFGH")
 * @param link.url - Full URL to open, with any code it needs embedded
 * @param link.browserOpened - Whether the browser was successfully opened
 * @param link.isTTY - Whether stdin is a TTY (controls copy-to-clipboard hint)
 * @param link.purpose - What opening the URL is for, as in "to sign in"
 * @returns Array of strings to emit via `log.log()`, one per call
 */
export function buildDeviceFlowDisplay(link: {
  userCode: string;
  url: string;
  browserOpened: boolean;
  isTTY: boolean;
  purpose: string;
}): string[] {
  const { userCode, url, browserOpened, isTTY, purpose } = link;
  const lines: string[] = [];

  lines.push("");
  // URL is emitted as plain text (no markdown rendering) so it stays
  // intact for copy-paste in all output modes including plain/CI.
  lines.push(`  URL:  ${url}`);
  lines.push(renderInlineMarkdown(`  Code: \`${userCode}\``));
  lines.push("");

  if (!browserOpened) {
    const copyHint = isTTY ? renderInlineMarkdown(" *(`c` to copy URL)*") : "";
    lines.push(`  Copy the URL above to ${purpose}.${copyHint}`);
    lines.push("");
  }

  return lines;
}

/** Lowest log level at which the logger shows `info` messages. */
const LINK_LOG_LEVEL = parseLogLevel("info");

/** A link that someone approves in a browser while the CLI waits. */
export type ApprovalLink = {
  /** Page to open, complete with everything it needs */
  url: string;
  /** Code the page shows too, so the approver can compare them */
  userCode: string;
  /** What opening the URL is for, as in "to sign in" */
  purpose: string;
  /**
   * Message for a coding agent that has to pass the link on to its user. When
   * set, nothing opens a browser or reads the keyboard.
   */
  relayMessage?: string | undefined;
  /** Instructions shown between the link's introduction and the URL */
  notes?: readonly string[];
  /** Spinner text while the CLI waits for the approval */
  waitingMessage: string;
  /** Logger of the command that shows the link */
  log: Pick<typeof logger, "info" | "log" | "start">;
};

/**
 * Show a link to approve: open it in the browser, or show a QR code when that
 * fails, and always print the URL and code. Everything goes to stderr through
 * the logger right away, so an agent or a `--json` caller sees the link while
 * the command is still waiting. A log level that hides the logger's messages
 * doesn't hide the link: without it, the command could never finish.
 *
 * @returns Stops listening for the `c` (copy URL) key; call it when the wait
 *   ends, whatever the outcome
 */
export async function showApprovalLink(
  link: ApprovalLink,
): Promise<() => void> {
  const { url, log: linkLog, relayMessage } = link;
  const show =
    logger.level >= LINK_LOG_LEVEL
      ? linkLog
      : { info: printLine, log: printLine };
  const isTTY = !relayMessage && process.stdin.isTTY;
  const browserOpened = !relayMessage && (await openBrowser(url));

  if (relayMessage) {
    show.info(relayMessage);
  } else if (browserOpened) {
    show.info("Opening in browser...");
  } else {
    // Show QR code as fallback when browser can't open
    show.info("Scan this QR code or visit the URL below:");
    show.log(await generateQRCode(url));
  }

  for (const note of link.notes ?? []) {
    show.info(note);
  }

  const displayLines = buildDeviceFlowDisplay({
    userCode: link.userCode,
    url,
    browserOpened,
    isTTY,
    purpose: link.purpose,
  });
  for (const line of displayLines) {
    show.log(line);
  }

  // Use a spinner for the "waiting" state instead of raw polling dots
  linkLog.start(link.waitingMessage);

  return isTTY
    ? setupCopyKeyListener(process.stdin, () => url)
    : () => {
        /* nothing listens */
      };
}

/**
 * Run the interactive OAuth device flow login.
 *
 * Handles the full device flow including:
 * - Displaying verification URL and user code
 * - Opening browser automatically (or showing QR code as fallback)
 * - Setting up keyboard listener for copying URL
 * - Storing the token and user info on success
 *
 * All UI output goes to stderr via the logger, keeping stdout clean for
 * structured command output. A spinner replaces raw polling dots for a
 * cleaner interactive experience.
 *
 * @param options - Optional configuration
 * @returns Structured login result on success, or null on failure/cancellation
 */
export async function runInteractiveLogin(
  options?: InteractiveLoginOptions,
): Promise<LoginResult | null> {
  const timeout = options?.timeout ?? 900_000; // 15 minutes default
  const scope = options?.scope;
  const expectedEmail = options?.expectedEmail;

  log.info(
    expectedEmail
      ? `Starting authentication for ${expectedEmail}...`
      : "Starting authentication...",
  );

  // Object wrapper needed for TypeScript control flow analysis with async callbacks
  const keyListener = { cleanup: null as (() => void) | null };

  try {
    const tokenResponse = await performDeviceFlow(
      {
        onUserCode: async (
          userCode,
          _verificationUri,
          verificationUriComplete,
        ) => {
          keyListener.cleanup = await showApprovalLink({
            url: verificationUriComplete,
            userCode,
            purpose: "sign in",
            relayMessage: options?.relayDeviceCode
              ? "To finish signing in to the Sentry CLI, ask the user to open the URL below and approve the request. Keep this command running while they approve."
              : undefined,
            notes: expectedEmail
              ? [
                  `Approve the request in a browser signed in to Sentry as ${expectedEmail}.`,
                ]
              : [],
            waitingMessage: "Waiting for authorization...",
            log,
          });
        },
      },
      timeout,
      scope,
      expectedEmail,
    );

    // Stop the spinner
    log.success("Authorization received!");

    const user = tokenResponse.user;
    assertExpectedLoginEmail(expectedEmail, user?.email);
    assertReauthorizingSameUser(options?.accountId, user);

    // Store the token
    await completeOAuthFlow(tokenResponse, {
      newAccount: options?.newAccount,
      accountId: options?.accountId,
    });

    // Store user info from token response for telemetry and display
    if (user) {
      try {
        setUserInfo({
          userId: user.id,
          email: user.email ?? undefined,
          name: user.name ?? undefined,
        });
      } catch (error) {
        // Report to Sentry but don't block auth - user info is not critical
        reportCliError(error);
      }
    } else if (!options?.newAccount) {
      // The active account's credentials were replaced in place; without
      // user info for the new ones, forget the previous user's identity
      // rather than showing it against a token that may belong to someone else.
      try {
        clearUserInfo();
      } catch (error) {
        reportCliError(error);
      }
    }

    const result: LoginResult = {
      method: "oauth",
      configPath: getDbPath(),
      expiresIn: tokenResponse.expires_in,
      refreshEnabled: Boolean(tokenResponse.refresh_token),
    };
    if (user) {
      result.user = toLoginUser(user);
    }
    return result;
  } catch (err) {
    log.fail("Authorization failed");
    log.error(formatError(err));
    return null;
  } finally {
    // Always cleanup keyboard listener
    keyListener.cleanup?.();
  }
}
