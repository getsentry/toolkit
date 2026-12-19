/**
 * sentry auth signup
 *
 * Create a Sentry account from the terminal and log the CLI in to it. The
 * CLI solves a proof-of-work challenge in place of a captcha, Sentry emails a
 * code to prove the address, and verifying the code returns a setup code
 * that logs the CLI in. The account has no password: Sentry emails a link to
 * set one, so nobody types a password into a terminal or an agent.
 */

import { isatty } from "node:tty";
import type { SentryContext } from "../../../context.js";
import { sentry } from "../../../lib/app-identity.js";
import { buildCommand } from "../../../lib/command.js";
import { parseText } from "../../../lib/completion-target.js";
import {
  getAccountIdToReplace,
  hasStoredAuthCredentials,
} from "../../../lib/db/auth.js";
import { CliError, ValidationError } from "../../../lib/errors.js";
import { CommandOutput } from "../../../lib/formatters/output.js";
import { formatLocalDateTime } from "../../../lib/formatters/time-utils.js";
import { getGitConfig } from "../../../lib/git.js";
import { interactivePromptsAllowed } from "../../../lib/interactive-prompts.js";
import { logger } from "../../../lib/logger.js";
import { startProgressLine } from "../../../lib/polling.js";
import { prompt } from "../../../lib/prompt.js";
import type { SignupDetails } from "../../../lib/signup/api.js";
import {
  finishSignup,
  getSignupHost,
  recordSignupOutcome,
  SIGNUP_CODE_LIFETIME_HOURS,
  SignupCodeError,
  startSignup,
} from "../../../lib/signup/flow.js";
import {
  clearPendingSignup,
  savePendingSignup,
} from "../../../lib/signup/pending.js";
import type {
  SignupOutput,
  SignupResult,
} from "../../../output-schemas/signup.js";
import { SignupOutputSchema } from "../../../generated/output-schemas/signup.js";
import { formatLoginResult } from "../login.js";

const log = logger.withTag("signup");

/** Sentry's code attempt limit; after that the person starts over. */
const MAX_CODE_ATTEMPTS = 5;

type Region = "us" | "de";

/** Where sentry.io can store an organization's data. */
const REGIONS: readonly { value: Region; label: string; hint: string }[] = [
  { value: "us", label: "United States", hint: "us" },
  { value: "de", label: "European Union", hint: "de, in Germany" },
];

/** What the spinner says while the CLI solves the proof of work. */
const SOLVING_MESSAGES = [
  "Proving you're not a robot...",
  "Doing a little math instead of a captcha...",
  "Warming up your CPU, you're welcome...",
  "Finding the magic number...",
  "Crunching numbers so nobody has to click on traffic lights...",
] as const;

const SOLVING_MESSAGE_INTERVAL_MS = 2500;

/**
 * Spinner text after `attempts` key derivations. There's no percentage: the
 * client can't know how many attempts the challenge needs until it finds it.
 */
export function solvingMessage(attempts: number, elapsedMs: number): string {
  const index =
    Math.floor(elapsedMs / SOLVING_MESSAGE_INTERVAL_MS) %
    SOLVING_MESSAGES.length;
  return `${SOLVING_MESSAGES[index]} (attempt ${attempts})`;
}

/** Start the signup, with a spinner while the proof of work runs. */
async function startSignupWithProgress(
  host: string,
  details: SignupDetails,
): Promise<string> {
  const progress = startProgressLine(SOLVING_MESSAGES[0]);
  if (!progress) {
    log.info("Solving the signup challenge (a few seconds)...");
    return await startSignup(host, details);
  }
  const started = Date.now();
  try {
    return await startSignup(host, details, (attempts) =>
      progress.setMessage(solvingMessage(attempts, Date.now() - started)),
    );
  } finally {
    progress.stop();
  }
}

const TERMS_URL = "https://sentry.io/terms/";
const PRIVACY_URL = "https://sentry.io/privacy/";

type SignupFlags = {
  readonly name?: string;
  readonly org?: string;
  readonly region?: Region;
  readonly "agree-terms": boolean;
  readonly force: boolean;
};

class SignupCancelledError extends CliError {
  constructor() {
    super("Signup cancelled.");
    this.name = "SignupCancelledError";
  }
}

/**
 * Ask for an answer. A default, such as the git config email, shows grayed
 * out and is used when the person just presses Enter.
 */
async function ask(message: string, defaultValue?: string): Promise<string> {
  const answer = await prompt(message, {
    type: "text",
    ...(defaultValue !== undefined && {
      placeholder: defaultValue,
      default: defaultValue,
    }),
  });
  if (typeof answer !== "string") {
    throw new SignupCancelledError();
  }
  const value = answer.trim();
  return value || (await ask(message, defaultValue));
}

/** Time zones outside `Europe/` that are in the European Union. */
const EU_ATLANTIC_TIME_ZONES = new Set([
  "Atlantic/Azores",
  "Atlantic/Canary",
  "Atlantic/Madeira",
]);

/**
 * The region to preselect when asking where to store data: the European
 * Union for a European time zone, the United States otherwise. The person
 * still picks; this only saves a keystroke for most of them.
 */
export function suggestedRegion(
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone,
): Region {
  return timeZone.startsWith("Europe/") || EU_ATLANTIC_TIME_ZONES.has(timeZone)
    ? "de"
    : "us";
}

async function askRegion(): Promise<Region> {
  const region = await prompt("Where should Sentry store your data?", {
    type: "select",
    options: REGIONS,
    initial: suggestedRegion(),
  });
  if (typeof region !== "string") {
    throw new SignupCancelledError();
  }
  return region;
}

/** Ask for whatever the flags didn't give, defaulting from git config. */
async function promptForDetails(
  flags: SignupFlags,
  email: string | undefined,
): Promise<SignupDetails> {
  const details = {
    email: email ?? (await ask("Email", getGitConfig("user.email"))),
    name: flags.name ?? (await ask("Your name", getGitConfig("user.name"))),
    organizationName: flags.org ?? (await ask("Organization name")),
    region: flags.region ?? (await askRegion()),
  };
  if (!flags["agree-terms"]) {
    const agreed = await prompt(
      `Do you agree to Sentry's Terms of Service (${TERMS_URL}) and Privacy Policy (${PRIVACY_URL})?`,
      { type: "confirm", initial: false },
    );
    if (agreed !== true) {
      throw new SignupCancelledError();
    }
  }
  return details;
}

/** Ask for the emailed code until Sentry accepts it or the attempts run out. */
async function promptForCode(
  host: string,
  verificationId: string,
): Promise<SignupResult> {
  for (let attempt = 1; ; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each attempt waits for the person
    const code = await ask("Code from the email").catch((error: unknown) => {
      if (error instanceof SignupCancelledError) {
        recordSignupOutcome("await_code", "cancelled");
      }
      throw error;
    });
    try {
      // oxlint-disable-next-line no-await-in-loop -- each attempt waits for the person
      return await finishSignup(host, verificationId, code);
    } catch (error) {
      if (!(error instanceof SignupCodeError) || attempt >= MAX_CODE_ATTEMPTS) {
        throw error;
      }
      log.warn(error.message.split("\n")[0] ?? error.message);
    }
  }
}

function formatPasswordSetup(result: SignupResult): string {
  if (!result.passwordSetupEmailSent) {
    return "";
  }
  const until = result.passwordSetupExpiresAt
    ? ` It works until ${formatLocalDateTime(result.passwordSetupExpiresAt)}.`
    : "";
  return `\nTo log in to Sentry in a browser, set a password with the link we emailed you.${until}\n`;
}

export function formatSignupResult(result: SignupResult): string {
  return formatLoginResult(result) + formatPasswordSetup(result);
}

export function formatSignupOutput(output: SignupOutput): string {
  if (output.account) {
    return formatSignupResult(output.account);
  }
  return (
    `We emailed a code to ${output.email}. Finish signing up with:\n\n` +
    `  ${sentry`auth signup verify <code>`}\n\n` +
    `The code works until ${formatLocalDateTime(output.codeExpiresAt)}.\n`
  );
}

/** Without a terminal, every detail must come from the arguments. */
function detailsFromArguments(
  flags: SignupFlags,
  email: string | undefined,
): SignupDetails {
  const missing = [
    ...(email === undefined ? ["<email>"] : []),
    ...(flags.name === undefined ? ["--name"] : []),
    ...(flags.org === undefined ? ["--org"] : []),
    ...(flags.region === undefined ? ["--region"] : []),
    ...(flags["agree-terms"] ? [] : ["--agree-terms"]),
  ];
  if (
    missing.length > 0 ||
    email === undefined ||
    flags.name === undefined ||
    flags.org === undefined ||
    flags.region === undefined
  ) {
    throw new ValidationError(
      `Without a terminal, '${sentry`auth signup`}' needs ${missing.join(", ")}. ` +
        `Example: ${sentry`auth signup jane@example.com --name "Jane Doe" --org Acme --region us --agree-terms`}`,
    );
  }
  return {
    email,
    name: flags.name,
    organizationName: flags.org,
    region: flags.region,
  };
}

export const startCommand = buildCommand({
  auth: false,
  // Safe to skip: getSignupHost() always signs up on sentry.io, so a repo's
  // .sentryclirc can't redirect the signup.
  skipRcUrlCheck: true,
  // The email, name and organization name are personal data.
  redactTelemetry: { args: true, flags: ["name", "org"] },
  docs: {
    brief: "Start a signup",
    fullDescription:
      "Create a Sentry account on sentry.io without a browser, and log the CLI in to it.\n\n" +
      "In a terminal, asks for your email (default: git config user.email), name (default: " +
      "git config user.name), organization name, and where to store your data (--region: us for " +
      "the United States, de for the European Union; a European time zone preselects de), unless " +
      "arguments give them. Sentry emails " +
      "you a code; enter it to create the account.\n\n" +
      "Without a terminal, or with --json, it never asks: the email, --name, --org, --region and " +
      "--agree-terms must be given. It stops once Sentry emails the code; finish with " +
      "'sentry auth signup verify <code>' within 2 hours.\n\n" +
      "The account has no password, and the CLI never asks for one. Sentry emails a link to " +
      "set one, for logging in to sentry.io in a browser.\n\n" +
      "Signing up means you agree to Sentry's Terms of Service and Privacy Policy. " +
      "--agree-terms skips that question.",
    examples: [
      { description: "Sign up, answering questions", run: "auth signup" },
      {
        description:
          "Sign up without prompts (for agents), then finish with the emailed code",
        run: [
          'auth signup jane@example.com --name "Jane Doe" --org Acme --region us --agree-terms --json',
          "auth signup verify AB12CD34 --json",
        ],
      },
    ],
  },
  parameters: {
    flags: {
      name: {
        kind: "parsed",
        parse: parseText,
        brief: "Your name",
        optional: true,
      },
      org: {
        kind: "parsed",
        parse: parseText,
        brief: "Name of the organization to create",
        optional: true,
      },
      region: {
        kind: "enum",
        values: ["us", "de"],
        brief:
          "Where Sentry stores your data: us (United States) or de (European Union)",
        optional: true,
      },
      "agree-terms": {
        kind: "boolean",
        brief: "Agree to Sentry's Terms of Service and Privacy Policy",
        default: false,
      },
      force: {
        kind: "boolean",
        brief: "Replace the stored login for this server",
        default: false,
      },
    },
    positional: {
      kind: "tuple",
      parameters: [
        {
          placeholder: "email",
          brief: "Email for the new account (default: git config user.email)",
          parse: parseText,
          optional: true,
        },
      ],
    },
  },
  output: { human: formatSignupOutput, schema: SignupOutputSchema },
  async *func(this: SentryContext, flags: SignupFlags, email?: string) {
    const host = getSignupHost();
    if (
      (getAccountIdToReplace(host) !== undefined ||
        hasStoredAuthCredentials()) &&
      !flags.force
    ) {
      throw new ValidationError(
        `You're already logged in. Run '${sentry`auth logout`}' first, or use --force to replace that login.`,
        "force",
      );
    }
    if (!(interactivePromptsAllowed() && isatty(0))) {
      // Two steps: the person reads the code from their email and hands it
      // to whoever runs `sentry auth signup verify`, such as an agent.
      const details = detailsFromArguments(flags, email);
      const verificationId = await startSignup(host, details);
      const expiresAt = new Date(
        Date.now() + SIGNUP_CODE_LIFETIME_HOURS * 60 * 60 * 1000,
      ).toISOString();
      savePendingSignup({
        host,
        email: details.email,
        verificationId,
        expiresAt,
      });
      yield new CommandOutput<SignupOutput>({
        status: "code_sent",
        email: details.email,
        codeExpiresAt: expiresAt,
      });
      return;
    }

    const details = await promptForDetails(flags, email);
    // A new signup abandons any earlier two-step one, whose code could
    // otherwise replace this login later through `auth signup verify`.
    clearPendingSignup();
    const verificationId = await startSignupWithProgress(host, details);
    // Logs go to Sentry, so this line leaves out the email address.
    log.info("We emailed you a code.");
    yield new CommandOutput<SignupOutput>({
      status: "signed_up",
      email: details.email,
      account: await promptForCode(host, verificationId),
    });
  },
});
