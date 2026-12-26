/**
 * sentry auth signup verify
 *
 * Second step of a non-interactive signup: verify the emailed code, which
 * creates the account, and log the CLI in to it.
 */

import type { SentryContext } from "../../../context.js";
import { SignupOutputSchema } from "../../../generated/output-schemas/signup.js";
import { sentry } from "../../../lib/app-identity.js";
import { buildCommand } from "../../../lib/command.js";
import { parseText } from "../../../lib/completion-target.js";
import { ValidationError } from "../../../lib/errors.js";
import { CommandOutput } from "../../../lib/formatters/output.js";
import { finishSignup, SignupCodeError } from "../../../lib/signup/flow.js";
import {
  clearPendingSignup,
  loadPendingSignup,
} from "../../../lib/signup/pending.js";
import type { SignupOutput } from "../../../output-schemas/signup.js";
import { formatSignupOutput } from "./start.js";

export const verifyCommand = buildCommand({
  auth: false,
  skipRcUrlCheck: true,
  // The emailed code is a secret.
  redactTelemetry: { args: true },
  docs: {
    brief: "Finish a signup with the emailed code",
    fullDescription:
      "Verify the code Sentry emailed after 'sentry auth signup' without a terminal. " +
      "That creates the account and logs the CLI in to it.\n\n" +
      "A wrong code can be tried again, up to 5 times. Codes expire 2 hours after the " +
      "signup started; after that, run 'sentry auth signup' again for a new one.",
    examples: [
      {
        description: "Finish signing up",
        run: "auth signup verify AB12CD34",
      },
    ],
  },
  parameters: {
    positional: {
      kind: "tuple",
      parameters: [
        { placeholder: "code", brief: "Code from the email", parse: parseText },
      ],
    },
  },
  output: { human: formatSignupOutput, schema: SignupOutputSchema },
  async *func(this: SentryContext, _flags: object, code: string) {
    const pending = loadPendingSignup();
    if (!pending) {
      throw new ValidationError(
        `No signup is waiting for a code. Run '${sentry`auth signup`}' first.`,
      );
    }
    let account: SignupOutput["account"];
    try {
      account = await finishSignup(pending.host, pending.verificationId, code);
    } catch (error) {
      // A wrong code can be retried; anything else means starting over.
      if (!(error instanceof SignupCodeError)) {
        clearPendingSignup();
      }
      throw error;
    }
    clearPendingSignup();
    yield new CommandOutput<SignupOutput>({
      status: "signed_up",
      email: pending.email,
      account,
    });
  },
});
