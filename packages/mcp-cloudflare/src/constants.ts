import { SCOPES } from "@sentry/mcp-core/scopes";
import { isSentryHost } from "@sentry/toolkit-core/sentry-host";

export { SCOPES };

export interface OAuthScopeConfig {
  SENTRY_HOST?: string;
  SENTRY_OAUTH_SAVED_QUERY_SCOPES?: string;
}

export function getOAuthScopes(env?: OAuthScopeConfig): string[] {
  const scopes = Object.keys(SCOPES);
  const host = env?.SENTRY_HOST || "sentry.io";
  return isSentryHost(host) || env?.SENTRY_OAUTH_SAVED_QUERY_SCOPES === "true"
    ? scopes
    : scopes.filter((scope) => !scope.startsWith("saved_query:"));
}

/** Command that starts the local MCP server through the Sentry CLI (`sentry mcp`). */
export const CLI_MCP_COMMAND = "sentry";
export const CLI_MCP_ARGS = ["mcp"];
export const CLI_MCP_SNIPPET = [CLI_MCP_COMMAND, ...CLI_MCP_ARGS].join(" ");

export const CLI_INSTALL_COMMAND =
  "curl https://cli.sentry.dev/install -fsS | bash";
