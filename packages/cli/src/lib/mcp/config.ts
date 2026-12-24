/**
 * Validation and defaults for `sentry mcp` settings.
 *
 * Turns merged flags and environment values into the server configuration:
 * the Sentry target, granted access, and embedded agent provider settings.
 * The credential is resolved later, once the target host is known.
 */

import {
  ACTIVE_ACCESS,
  ALL_ACCESS,
  parseAccess,
  type Access,
} from "@sentry/mcp-core/access";
import {
  validateAndParseSentryUrlThrows,
  validateOpenAiBaseUrlThrows,
  validateSentryHostThrows,
} from "@sentry/mcp-core/utils/url-utils";
import { isSentryHost } from "@sentry/toolkit-core/sentry-host";
import { ValidationError } from "../errors.js";
import type { McpMergedArgs } from "./args.js";

/** Embedded agent providers the MCP server can use. */
export type McpAgentProvider =
  | "openai"
  | "azure-openai"
  | "anthropic"
  | "openrouter";

/** Validated `sentry mcp` configuration, before credential resolution. */
export type McpServerConfig = {
  sentryHost: string;
  sentryProtocol: "http" | "https";
  mcpUrl?: string | undefined;
  openaiBaseUrl?: string | undefined;
  openaiModel?: string | undefined;
  anthropicBaseUrl?: string | undefined;
  anthropicModel?: string | undefined;
  agentProvider?: McpAgentProvider | undefined;
  agentProviderFromFlag: boolean;
  experimental: boolean;
  /** Access granted for this session. */
  finalAccess: Set<Access>;
  /** Access removed with `--disable-access` or `MCP_DISABLE_ACCESS`. */
  disabledAccess: Access[];
  organizationSlug?: string | undefined;
  projectSlug?: string | undefined;
};

const AGENT_PROVIDERS: ReadonlySet<string> = new Set<McpAgentProvider>([
  "openai",
  "azure-openai",
  "anthropic",
  "openrouter",
]);

function isAgentProvider(value: string): value is McpAgentProvider {
  return AGENT_PROVIDERS.has(value);
}

/** Wrap mcp-core validation errors in the CLI's input validation error. */
function validated<T>(validate: () => T): T {
  try {
    return validate();
  } catch (error) {
    throw new ValidationError(
      error instanceof Error ? error.message : String(error),
    );
  }
}

export function formatInvalidAccess(
  invalid: string[],
  source?: string,
): string {
  const prefix = source ? `${source} provided` : "Invalid access provided";
  return `${prefix}: ${invalid.join(", ")}\nAccess options: ${ALL_ACCESS.join(", ")}`;
}

/** Resolve the Sentry host from `--url` or `--host`, defaulting to sentry.io. */
export function resolveHost(url?: string, host?: string): string {
  if (url) {
    return validated(() => validateAndParseSentryUrlThrows(url));
  }
  if (host) {
    validated(() => validateSentryHostThrows(host));
    return host;
  }
  return "sentry.io";
}

/**
 * Resolve granted access.
 *
 * stdio intentionally grants every active access when `--access` is absent, so
 * a local server works without extra configuration. The hosted OAuth flow
 * asks the user to choose instead. Seer is a sentry.io service: self-hosted
 * autofix endpoints answer 500 without it, so it is left out of the implicit
 * default there; `--access=seer` or `--all-access` opt back in.
 */
function resolveAccess(
  input: McpMergedArgs,
  sentryHost: string,
): { finalAccess: Set<Access>; disabledAccess: Access[] } {
  if (input.access && input.allAccess) {
    throw new ValidationError("--all-access cannot be combined with --access.");
  }

  let finalAccess: Set<Access>;
  if (input.allAccess) {
    finalAccess = new Set<Access>(ACTIVE_ACCESS);
  } else if (input.access) {
    const { valid, invalid } = parseAccess(input.access);
    if (invalid.length > 0) {
      throw new ValidationError(formatInvalidAccess(invalid));
    }
    if (valid.size === 0) {
      throw new ValidationError(
        "Invalid access provided. No valid access found.",
      );
    }
    finalAccess = valid;
  } else {
    finalAccess = new Set<Access>(ACTIVE_ACCESS);
    if (!isSentryHost(sentryHost)) {
      finalAccess.delete("seer");
    }
  }

  const disabledAccess: Access[] = [];
  if (input.disableAccess) {
    const { valid: accessToDisable, invalid } = parseAccess(
      input.disableAccess,
    );
    if (invalid.length > 0) {
      throw new ValidationError(
        formatInvalidAccess(invalid, "--disable-access"),
      );
    }
    for (const access of accessToDisable) {
      finalAccess.delete(access);
      disabledAccess.push(access);
    }
    if (finalAccess.size === 0) {
      throw new ValidationError(
        "All access has been disabled. At least one access must remain enabled.",
      );
    }
  }

  return { finalAccess, disabledAccess };
}

function resolveAgentProvider(value?: string): McpAgentProvider | undefined {
  if (!value) {
    return;
  }
  const provider = value.toLowerCase();
  if (!isAgentProvider(provider)) {
    throw new ValidationError(
      `Invalid agent provider "${value}". Must be "openai", "azure-openai", "anthropic", or "openrouter".`,
    );
  }
  return provider;
}

/** Validate merged settings and apply defaults. */
export function finalizeMcpConfig(input: McpMergedArgs): McpServerConfig {
  if (input.insecureHttp && input.url) {
    throw new ValidationError(
      "--insecure-http cannot be used with --url. For plain HTTP, set an http:// SENTRY_URL instead.",
    );
  }

  const sentryHost = resolveHost(input.url, input.host);
  if (input.insecureHttp && isSentryHost(sentryHost)) {
    throw new ValidationError(
      "Plain HTTP is only supported for self-hosted Sentry hosts.",
    );
  }
  const { finalAccess, disabledAccess } = resolveAccess(input, sentryHost);

  return {
    sentryHost,
    sentryProtocol: input.insecureHttp ? "http" : "https",
    mcpUrl: input.mcpUrl,
    // Anthropic base URLs follow the same rules as OpenAI ones.
    openaiBaseUrl: input.openaiBaseUrl
      ? validated(() => validateOpenAiBaseUrlThrows(input.openaiBaseUrl ?? ""))
      : undefined,
    openaiModel: input.openaiModel,
    anthropicBaseUrl: input.anthropicBaseUrl
      ? validated(() =>
          validateOpenAiBaseUrlThrows(input.anthropicBaseUrl ?? ""),
        )
      : undefined,
    anthropicModel: input.anthropicModel,
    agentProvider: resolveAgentProvider(input.agentProvider),
    agentProviderFromFlag: input.agentProviderFromFlag,
    experimental: input.experimental,
    finalAccess,
    disabledAccess,
    organizationSlug: input.organizationSlug,
    projectSlug: input.projectSlug,
  };
}
