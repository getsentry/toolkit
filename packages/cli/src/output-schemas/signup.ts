/**
 * Output schemas of `sentry auth signup`.
 */

import {
  boolean,
  description,
  type InferOutput,
  object,
  optional,
  picklist,
  pipe,
  string,
} from "valibot";
import { BootstrapResultSchema } from "./auth.js";

/** A finished signup: the new login, plus how the person sets a password. */
export const SignupResultSchema = object({
  ...BootstrapResultSchema.entries,
  passwordSetupEmailSent: pipe(
    boolean(),
    description("Whether Sentry emailed a link to set a password"),
  ),
  passwordSetupExpiresAt: optional(
    pipe(
      string(),
      description("When the set-password link expires (ISO 8601)"),
    ),
  ),
});

/** What `sentry auth signup` outputs once the account exists. */
export type SignupResult = InferOutput<typeof SignupResultSchema>;

/** What `sentry auth signup` and `sentry auth signup verify` output. */
export const SignupOutputSchema = object({
  status: pipe(
    picklist(["code_sent", "signed_up"]),
    description(
      "code_sent: Sentry emailed a code that finishes the signup. signed_up: the account exists and the CLI is logged in",
    ),
  ),
  email: pipe(string(), description("Email of the new account")),
  codeExpiresAt: optional(
    pipe(
      string(),
      description("When the emailed code stops working (ISO 8601)"),
    ),
  ),
  account: optional(SignupResultSchema),
});

export type SignupOutput = InferOutput<typeof SignupOutputSchema>;
