import { ApiAuthenticationError } from "@sentry/api/client";
import { z } from "zod";

/**
 * A 401 that Sentry sends with a structured `{ code, message, extra }`
 * detail. Sentry uses these for conditions the user clears by acting in
 * Sentry, such as `2fa-required` or `member-disabled-over-limit` (`auth_challenge` on
 * `SentryAPIException` in getsentry/sentry); the token is still valid. A
 * token Sentry no longer accepts gets DRF's plain string detail instead,
 * such as "Invalid token".
 */
export interface SentryAuthChallenge {
  code: string;
  message?: string;
  /** Where the user clears it, when Sentry sends an absolute URL. */
  url?: string;
}

const CHALLENGE_CODE = /^[a-z0-9][a-z0-9-]{0,63}$/;

function findAuthenticationError(
  error: unknown,
): ApiAuthenticationError | undefined {
  let current = error;
  for (let i = 0; i < 3; i++) {
    if (current instanceof ApiAuthenticationError) return current;
    if (!(current instanceof Error)) return undefined;
    current = current.cause;
  }
  return undefined;
}

const ChallengeBodySchema = z.object({
  detail: z.object({
    code: z.string().regex(CHALLENGE_CODE),
    message: z.string().optional(),
    extra: z
      .object({
        loginUrl: z.unknown().optional(),
        next: z.unknown().optional(),
      })
      .partial()
      .nullish(),
  }),
});

function asHttpsUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    return new URL(value).protocol === "https:" ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Returns the challenge behind an upstream 401, or undefined when Sentry
 * rejected the token itself. Looks through up to two `cause` wrappers, like
 * `isApiAuthenticationErrorDeep`.
 */
export function getSentryAuthChallenge(
  error: unknown,
): SentryAuthChallenge | undefined {
  const parsed = ChallengeBodySchema.safeParse(
    findAuthenticationError(error)?.responseBody,
  );
  if (!parsed.success) {
    return undefined;
  }
  const { code, message, extra } = parsed.data.detail;
  const url = asHttpsUrl(extra?.loginUrl) ?? asHttpsUrl(extra?.next);
  return {
    code,
    ...(message ? { message } : {}),
    ...(url ? { url } : {}),
  };
}
