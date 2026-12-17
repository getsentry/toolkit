/**
 * The steps of a CLI signup, shared by the interactive and two-step commands.
 *
 * @module
 */

import { metrics } from "@sentry/node";
import { sentry } from "../app-identity.js";
import { DEFAULT_SENTRY_URL, getConfiguredSentryUrl } from "../constants.js";
import { ApiError, ConfigError, ValidationError } from "../errors.js";
import { getClientId, resolveOAuthScopeString } from "../oauth.js";
import { isSentrySaasUrl } from "../sentry-urls.js";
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

/**
 * The Sentry instance to sign up on, which is always sentry.io. Refuses when
 * the CLI is configured for another instance, because self-hosted instances
 * have no signup flow and a signup there would go somewhere unexpected.
 */
export function getSignupHost(): string {
  const configured = getConfiguredSentryUrl();
  if (configured && !isSentrySaasUrl(configured)) {
    throw new ConfigError(
      `Signing up from the CLI only works for sentry.io, but the CLI is configured for ${configured}.`,
      "Create accounts on a self-hosted instance through its web UI.",
    );
  }
  return DEFAULT_SENTRY_URL;
}

/** A step of a CLI signup, for the `signup.outcome` metric. */
export type SignupStep =
  | "challenge"
  | "solve"
  | "signup"
  | "await_code"
  | "verify"
  | "token_exchange";

/**
 * Count how a signup step ended, so dashboards show where signups stop. Split
 * by agent through the CLI's `agent` tag.
 */
export function recordSignupOutcome(
  step: SignupStep,
  result: "success" | "failed" | "cancelled",
): void {
  metrics.count("signup.outcome", 1, { attributes: { step, result } });
}

async function signupStep<T>(
  step: SignupStep,
  run: () => Promise<T>,
): Promise<T> {
  try {
    const value = await run();
    recordSignupOutcome(step, "success");
    return value;
  } catch (error) {
    recordSignupOutcome(step, "failed");
    throw error;
  }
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
  const challenge = await signupStep("challenge", () =>
    requestSignupChallenge(host, details.email),
  );
  const proofOfWork = await signupStep("solve", () =>
    solveSignupChallenge(challenge, onAttempt ? { onAttempt } : {}),
  );
  return await signupStep("signup", () =>
    submitSignup(host, details, proofOfWork),
  );
}

/** Thrown when Sentry rejects the code, so the interactive command can re-ask. */
export class SignupCodeError extends ValidationError {
  constructor(serverMessage: string) {
    super(
      `${serverMessage}\n\nCodes expire ${SIGNUP_CODE_LIFETIME_HOURS} hours after the signup started. ` +
        `If yours may have expired, run '${sentry`auth signup`}' again for a new one.`,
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
    verified = await signupStep("verify", () =>
      verifySignupCode(host, {
        verificationId,
        code: code.trim(),
        clientId: getClientId(),
        scopes: resolveOAuthScopeString().split(" "),
      }),
    );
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
  const login = await signupStep("token_exchange", () =>
    bootstrapAuthentication({
      code: verified.setupCode,
      url: host,
      force: true,
    }),
  );
  return {
    ...login,
    passwordSetupEmailSent: verified.passwordSetupEmailSent,
    ...(verified.passwordSetupExpiresAt !== undefined && {
      passwordSetupExpiresAt: verified.passwordSetupExpiresAt,
    }),
  };
}
