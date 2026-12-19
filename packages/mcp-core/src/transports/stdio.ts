/**
 * Standard I/O transport for the MCP server.
 *
 * Connects a built server to stdin/stdout so a host process (such as
 * `sentry mcp`) can serve MCP over pipes. Host-specific setup — argument
 * parsing, credentials, and SDK initialization — stays with the host.
 *
 * @example
 * ```typescript
 * import { buildServer } from "@sentry/mcp-core/server";
 * import { startStdio } from "@sentry/mcp-core/transports/stdio";
 *
 * const server = buildServer({ context });
 * const { closed } = await startStdio(server, context);
 * await closed;
 * ```
 *
 * Uses MCP SDK v2, like the Cloudflare worker. Its transport closes when the
 * client closes stdin, which is what resolves `closed`.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import {
  StdioServerTransport,
  serveStdio,
} from "@modelcontextprotocol/server/stdio";
import { startNewTrace, startSpan } from "@sentry/core";
import { logWarn } from "../telem/logging";
import { getServerVersion } from "../version";

export type StdioServerContext = {
  sentryHost?: string;
  mcpUrl?: string;
  experimentalMode?: boolean;
};

function getStdioSpanAttributes(
  context: StdioServerContext,
): Record<string, string | boolean> {
  const version = getServerVersion();
  const attributes: Record<string, string | boolean> = {
    "app.transport": "stdio",
    "app.server.version": version,
    "app.server.mode.experimental": context.experimentalMode ?? false,
    "network.transport": "pipe",
    "service.version": version,
  };

  if (context.sentryHost) {
    attributes["app.upstream.host"] = context.sentryHost;
  }
  if (context.mcpUrl) {
    attributes["app.url.full"] = context.mcpUrl;
  }

  return attributes;
}

/** A connected stdio server. */
export type StdioConnection = {
  /** Resolves when the transport closes, e.g. after the client closes stdin. */
  closed: Promise<void>;
};

/**
 * Connect the server to stdio inside a `mcp.server/stdio` span.
 *
 * Given a server, the connection speaks the 2025 handshake (`initialize`).
 * Given a factory, the SDK's `serveStdio` picks the protocol era from the
 * client's opening message, so clients that negotiate revision 2026-07-28
 * get it, and extensions such as Events that need it. The factory builds
 * one server for the era the connection settles on.
 *
 * Context is already captured in tool handler closures by `buildServer()`;
 * it is only read here for telemetry attributes.
 */
export async function startStdio(
  server: McpServer | (() => McpServer),
  context: StdioServerContext,
): Promise<StdioConnection> {
  const transport = new StdioServerTransport();
  await startNewTrace(async () => {
    return await startSpan(
      {
        name: "mcp.server/stdio",
        attributes: getStdioSpanAttributes(context),
      },
      async () => {
        if (typeof server === "function") {
          serveStdio(server, {
            transport,
            onerror: (error) =>
              logWarn(error, {
                loggerScope: ["server", "transport"],
                extra: { phase: "stdio.serve" },
              }),
          });
          return;
        }
        await server.connect(transport);
      },
    );
  });
  // `connect()` and `serveStdio()` install their own close handler; chain onto it.
  const closed = new Promise<void>((resolve) => {
    const onServerClose = transport.onclose;
    transport.onclose = () => {
      onServerClose?.();
      resolve();
    };
  });
  return { closed };
}
