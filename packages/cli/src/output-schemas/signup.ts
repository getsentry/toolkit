/**
 * Output schemas of `sentry auth signup`.
 */

import {
  boolean,
  description,
  type InferOutput,
  object,
  optional,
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
