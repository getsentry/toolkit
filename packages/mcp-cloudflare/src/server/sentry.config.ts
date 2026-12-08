import type { CloudflareOptions } from "@sentry/cloudflare";
import * as Sentry from "@sentry/cloudflare";
import { sentryMcpFeedbackIntegration } from "@sentry/mcp-core/telem/feedback";
import { mcpServerBeforeSend } from "@sentry/mcp-core/telem/sentry";
import { LIB_VERSION } from "@sentry/mcp-core/version";
import type { Env } from "./types";

export default function getSentryConfig(env: Env): CloudflareOptions {
  const versionId = env.CF_VERSION_METADATA?.id;
  const scopeContext = {
    "app.server.version": LIB_VERSION,
    "app.upstream.host": env.SENTRY_HOST,
  };

  return {
    dsn: env.SENTRY_DSN,
    tracesSampleRate: 0.3,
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
    integrations: [
      Sentry.zodErrorsIntegration(),
      sentryMcpFeedbackIntegration(),
    ],
  };
}
