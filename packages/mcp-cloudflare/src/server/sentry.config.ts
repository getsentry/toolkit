import type { CloudflareOptions } from "@sentry/cloudflare";
import * as Sentry from "@sentry/cloudflare";
import { mcpServerBeforeSend } from "@sentry/mcp-core/telem/sentry";
import { LIB_VERSION } from "@sentry/mcp-core/version";
import type { Env } from "./types";

/**
 * Outgoing requests that get `sentry-trace` and `baggage` headers: the Sentry
 * API host and its region subdomains, such as `us.sentry.io`. Without a list,
 * the SDK adds them to every fetch, including client metadata documents on
 * hosts a client picked.
 */
function getTracePropagationTargets(sentryHost: string): RegExp[] {
  const host = sentryHost.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return [new RegExp(`^https?://([a-z0-9-]+\\.)*${host}(?:[:/?#]|$)`, "i")];
}

export default function getSentryConfig(env: Env): CloudflareOptions {
  const versionId = env.CF_VERSION_METADATA?.id;
  const scopeContext = {
    "app.server.version": LIB_VERSION,
    "app.upstream.host": env.SENTRY_HOST,
  };

  return {
    dsn: env.SENTRY_DSN,
    tracesSampleRate: 0.3,
    tracePropagationTargets: getTracePropagationTargets(
      env.SENTRY_HOST || "sentry.io",
    ),
    beforeSend: mcpServerBeforeSend,
    initialScope: {
      tags: scopeContext,
      // SDK v11 does not copy scope tags onto streamed spans.
      attributes: scopeContext,
    },
    ...(versionId ? { release: versionId } : {}),
    environment:
      env.SENTRY_ENVIRONMENT ??
      (process.env["NODE_ENV"] !== "production" ? "development" : "production"),
    integrations: [Sentry.zodErrorsIntegration()],
  };
}
