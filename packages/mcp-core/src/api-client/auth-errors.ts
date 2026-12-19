import {
  ApiAuthenticationError,
  isApiAuthenticationErrorDeep,
} from "@sentry/api/client";

/**
 * The upstream 401 behind `error` when Sentry accepted the token but denied
 * the request, or undefined.
 *
 * Sentry rejects a missing, expired, or revoked token with a plain
 * `{"detail": "<message>"}` body (DRF `AuthenticationFailed`). A 401 whose
 * body carries a `SentryAPIException` code, such as `2fa-required` or
 * `member-disabled-over-limit`, comes from an organization check that runs
 * after the token authenticated, so a new token gets the same answer.
 * Handles tools that rewrap the original with `{ cause: apiError }`.
 */
export function getUpstreamAccessDenial(
  error: unknown,
): ApiAuthenticationError | undefined {
  let current = error;
  for (let i = 0; i < 3; i++) {
    if (current instanceof ApiAuthenticationError) {
      return current.code ? current : undefined;
    }
    if (!(current instanceof Error)) return undefined;
    current = current.cause;
  }
  return undefined;
}

/**
 * Whether Sentry rejected the token itself with a 401, so revoking the grant
 * or refreshing the token can help.
 */
export function isUpstreamTokenRejected(error: unknown): boolean {
  return isApiAuthenticationErrorDeep(error) && !getUpstreamAccessDenial(error);
}
