/**
 * Shared scope handling for the `sentry integration` commands that change
 * what is installed.
 */

import { ApiError, explainApiError } from "../../lib/errors.js";

/**
 * Scope Sentry requires to install or uninstall an integration. Part of the
 * CLI's default scopes, but logins from before it was added lack it.
 */
export const INTEGRATIONS_SCOPE = "org:integrations";

/**
 * Explain a 403 from an integration endpoint. Sentry's reason may name neither
 * the scope nor the role, and the generic hint ("re-authenticate") doesn't
 * help when the user's org role is what's missing.
 *
 * @param error - Error thrown by the API call
 * @param options.summary - Error message, e.g. "Not allowed to remove this integration"
 * @param options.action - What needs the permission, e.g. "Removing integrations"
 * @param options.promptlessFlags - Flags of the command that skip
 *   re-authorization, e.g. "--yes or --json"
 * @param options.scopeMissing - The stored login lacks the scope and couldn't
 *   be elevated in this run (no interactive terminal, or prompts disabled by
 *   `promptlessFlags`, which must never block on the authorization flow)
 * @returns The explained error, or `error` itself when it isn't a 403
 */
export function explainIntegrationForbidden(
  error: unknown,
  options: {
    summary: string;
    action: string;
    promptlessFlags: string;
    scopeMissing: boolean;
  },
): unknown {
  if (!(error instanceof ApiError && error.status === 403)) {
    return error;
  }
  const { summary, action, promptlessFlags, scopeMissing } = options;
  const advice = scopeMissing
    ? `Your saved login predates the '${INTEGRATIONS_SCOPE}' scope. Re-authorization needs an interactive terminal and is skipped with ${promptlessFlags}.\n  ` +
      `Run this command in a terminal without ${promptlessFlags} to re-authorize, or use an auth token with the '${INTEGRATIONS_SCOPE}' scope.`
    : `${action} requires the '${INTEGRATIONS_SCOPE}' permission, which Sentry grants to org owners and managers.\n  ` +
      `If you use an auth token, make sure it has the '${INTEGRATIONS_SCOPE}' scope.`;
  return explainApiError(error, summary, advice);
}
