/**
 * The steps of a CLI signup, shared by the interactive and two-step commands.
 *
 * @module
 */

import { DEFAULT_SENTRY_URL } from "../constants.js";
import { getBootConfiguredSentryUrl } from "../env-token-host.js";
import { ApiError, ValidationError } from "../errors.js";
import { getClientId, resolveOAuthScopeString } from "../oauth.js";
import { normalizeHttpOrigin } from "../sentry-urls.js";
import { bootstrapAuthentication } from "../setup-code.js";
import type { SignupResult } from "../../output-schemas/signup.js";
import {
  requestSignupChallenge,
  type SignupDetails,
  submitSignup,
  verifySignupCode,
} from "./api.js";
import { solveSignupChallenge } from "./proof-of-work.js";

/** How long Sentry keeps a pending signup and its code. */
export const SIGNUP_CODE_LIFETIME_HOURS = 2;

/** The Sentry instance to sign up on: SENTRY_URL, else sentry.io. */
export function getSignupHost(): string {
  // Only the startup environment, never a URL a repo's .sentryclirc applied
  // later: that host would receive the emailed code and could redeem the new
  // account's setup code itself.
  const configured = getBootConfiguredSentryUrl();
  return (configured && normalizeHttpOrigin(configured)) ?? DEFAULT_SENTRY_URL;
}

/**
 * Solve a challenge and create the pending signup, which emails a code.
 * Returns the verification id the code is checked against.
 */
export async function startSignup(
  host: string,
  details: SignupDetails,
  onAttempt?: (attempts: number) => void,
): Promise<string> {
  const challenge = await requestSignupChallenge(host, details.email);
  const proofOfWork = await solveSignupChallenge(
    challenge,
    onAttempt ? { onAttempt } : {},
  );
  return await submitSignup(host, details, proofOfWork);
}

/** Thrown when Sentry rejects the code, so the interactive command can re-ask. */
export class SignupCodeError extends ValidationError {
  constructor(serverMessage: string) {
    super(
      `${serverMessage}\n\nCodes expire ${SIGNUP_CODE_LIFETIME_HOURS} hours after the signup started.`,
      "code",
    );
    this.name = "SignupCodeError";
  }
}

/**
 * Verify the emailed code, which creates the account, then log in with the
 * setup code Sentry returns. The account has no password; Sentry emails a
 * link to set one.
 */
export async function finishSignup(
  host: string,
  verificationId: string,
  code: string,
): Promise<SignupResult> {
  let verified: Awaited<ReturnType<typeof verifySignupCode>>;
  try {
    verified = await verifySignupCode(host, {
      verificationId,
      code: code.trim(),
      clientId: getClientId(),
      scopes: resolveOAuthScopeString().split(" "),
    });
  } catch (error) {
    // A rejected code comes back as `detail`; a rejected client or scope as field errors.
    if (
      error instanceof ApiError &&
      error.status === 400 &&
      error.detail !== undefined
    ) {
      throw new SignupCodeError(error.detail);
    }
    throw error;
  }
  // The caller already refused to replace an existing login without --force.
  const login = await bootstrapAuthentication({
    code: verified.setupCode,
    url: host,
    force: true,
  });
  return {
    ...login,
    passwordSetupEmailSent: verified.passwordSetupEmailSent,
    ...(verified.passwordSetupExpiresAt !== undefined && {
      passwordSetupExpiresAt: verified.passwordSetupExpiresAt,
    }),
  };
}
