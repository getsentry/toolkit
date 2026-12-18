/**
 * Requests to Sentry's signup endpoints, which only sentry.io has.
 *
 * They need no login and no cookies: the signup returns a verification id,
 * and verifying the emailed code with it returns a setup code that logs the
 * CLI in.
 *
 * @module
 */

import type { Challenge } from "altcha-lib";
import { looseObject, optional, safeParse, string, boolean } from "valibot";
import type { GenericSchema, InferOutput } from "valibot";
import { getLoginCommand } from "../app-identity.js";
import { ApiError, CliError, EXIT } from "../errors.js";
import { fetchWithConnectionError } from "../oauth.js";
import type { ProofOfWork } from "./proof-of-work.js";

/** What `sentry auth signup` sends to create the account. */
export type SignupDetails = {
  email: string;
  name: string;
  organizationName: string;
  /** Data storage region, such as `us` or `de`. Sentry picks one when unset. */
  region?: string;
};

const ChallengeSchema = looseObject({
  parameters: looseObject({ algorithm: string() }),
}) as unknown as GenericSchema<Challenge>;

const SignupResponseSchema = looseObject({ verificationId: string() });

const VerifyCodeResponseSchema = looseObject({
  setupCode: string(),
  passwordSetupEmailSent: boolean(),
  passwordSetupExpiresAt: optional(string()),
});

/** Result of verifying the emailed code. */
export type VerifyCodeResponse = InferOutput<typeof VerifyCodeResponseSchema>;

/** Turn a DRF error body into one message: `detail`, or each field's errors. */
export function formatSignupError(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null) {
    return;
  }
  const messages: string[] = [];
  for (const [field, value] of Object.entries(body)) {
    const text = Array.isArray(value) ? value.join(" ") : String(value);
    messages.push(
      field === "detail" || field === "details" ? text : `${field}: ${text}`,
    );
  }
  return messages.length > 0 ? messages.join("\n") : undefined;
}

/** Sentry's signup error for an email that already has an account. */
const EMAIL_ALREADY_REGISTERED =
  "An account is already registered with that email address.";

function isEmailAlreadyRegistered(body: unknown): boolean {
  if (typeof body !== "object" || body === null || !("email" in body)) {
    return false;
  }
  const { email } = body;
  return Array.isArray(email)
    ? email.includes(EMAIL_ALREADY_REGISTERED)
    : email === EMAIL_ALREADY_REGISTERED;
}

async function postSignupJson<T>(
  host: string,
  path: string,
  body: Record<string, unknown>,
  schema: GenericSchema<T>,
): Promise<T> {
  const response = await fetchWithConnectionError(`${host}${path}`, {
    method: "POST",
    redirect: "error",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data: unknown = await response.json().catch(() => undefined);
  if (response.status === 404) {
    throw new CliError(
      "Signing up from the CLI isn't available yet. Sign up at https://sentry.io/signup/ instead.",
    );
  }
  if (response.status === 400 && isEmailAlreadyRegistered(data)) {
    // Exit code 10 is "run sentry auth login", so agents log in instead of
    // retrying signup with another address.
    throw new CliError(
      `That email already has a Sentry account. Log in with '${getLoginCommand()}' instead.`,
      EXIT.AUTH_NOT_AUTHENTICATED,
    );
  }
  if (!response.ok) {
    const detail =
      typeof data === "object" && data !== null && "detail" in data
        ? String(data.detail)
        : undefined;
    throw new ApiError(
      formatSignupError(data) ?? `Signup request failed (${response.status})`,
      response.status,
      detail,
      path,
    );
  }
  const result = safeParse(schema, data);
  if (!result.success) {
    throw new ApiError(
      "Unexpected response from Sentry",
      response.status,
      undefined,
      path,
    );
  }
  return result.output;
}

/** Get a proof-of-work challenge for a signup with this email. */
export function requestSignupChallenge(
  host: string,
  email: string,
): Promise<Challenge> {
  return postSignupJson(
    host,
    "/api/0/signup/challenge/",
    { email },
    ChallengeSchema,
  );
}

/** Create the pending signup and email a code. Returns the verification id. */
export async function submitSignup(
  host: string,
  details: SignupDetails,
  proofOfWork: ProofOfWork,
): Promise<string> {
  const response = await postSignupJson(
    host,
    "/api/0/signup/",
    {
      email: details.email,
      name: details.name,
      organizationName: details.organizationName,
      ...(details.region !== undefined && {
        dataStorageLocation: details.region,
      }),
      iAgree: true,
      subscribe: false,
      verificationMethod: "code",
      referrer: "sentry-cli",
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      proofOfWork,
    },
    SignupResponseSchema,
  );
  return response.verificationId;
}

/** Verify the emailed code. Creates the account and returns a setup code. */
export function verifySignupCode(
  host: string,
  request: {
    verificationId: string;
    code: string;
    clientId: string;
    scopes: readonly string[];
  },
): Promise<VerifyCodeResponse> {
  return postSignupJson(
    host,
    "/api/0/signup/verify-code/",
    { ...request, scopes: [...request.scopes] },
    VerifyCodeResponseSchema,
  );
}
