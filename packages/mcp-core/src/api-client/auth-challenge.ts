import { ApiAuthenticationError } from "@sentry/api/client";
import { z } from "zod";

/**
 * A 401 that Sentry sends with a structured `{ code, message, extra }`
 * detail, for a condition the user clears by acting in Sentry
 * (`auth_challenge` on `SentryAPIException` in getsentry/sentry). For an
 * access token these are `2fa-required` and `member-disabled-over-limit`,
 * both scoped to one organization; the token stays valid. A token Sentry no
 * longer accepts gets DRF's plain string detail instead, such as "Invalid
 * token".
 */
export interface SentryAuthChallenge {
  code: string;
  message?: string;
}

const ChallengeBodySchema = z.object({
  detail: z.object({
    code: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
    message: z.string().optional(),
  }),
});

/**
 * Returns the challenge behind an upstream 401, or undefined when Sentry
 * rejected the token itself. Looks through up to two `cause` wrappers, like
 * `isApiAuthenticationErrorDeep`.
 */
export function getSentryAuthChallenge(
  error: unknown,
): SentryAuthChallenge | undefined {
  let current = error;
  for (let i = 0; i < 3 && current instanceof Error; i++) {
    if (current instanceof ApiAuthenticationError) {
      const parsed = ChallengeBodySchema.safeParse(current.responseBody);
      if (!parsed.success) return undefined;
      const { code, message } = parsed.data.detail;
      return message ? { code, message } : { code };
    }
    current = current.cause;
  }
  return undefined;
}
