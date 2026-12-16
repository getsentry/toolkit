/**
 * Where `sentry mcp` gets its `sentry local` reader. The `sentry` binary
 * sets the loader (see `CliEntry.loadMcpLocalTelemetry`); the
 * `@sentry/mcp-server` bundle never does, so the daemon client stays out of
 * that bundle and its sessions get no local tools.
 */

import type { LocalTelemetryReader } from "@sentry/mcp-core/types";

export type LocalTelemetryLoader = () => Promise<LocalTelemetryReader>;

let loader: LocalTelemetryLoader | undefined;

/** Set by the CLI runner before it starts the MCP server. */
export function setLocalTelemetryLoader(
  next: LocalTelemetryLoader | undefined,
): void {
  loader = next;
}

/** The loader this binary set, if any. */
export function getLocalTelemetryLoader(): LocalTelemetryLoader | undefined {
  return loader;
}
