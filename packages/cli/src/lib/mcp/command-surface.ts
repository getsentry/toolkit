/**
 * `sentry mcp --commands`: serve each exposed and stdio-only CLI command as its
 * own MCP tool through mcp-core's command surface. Only this server serves the
 * stdio-only ones (the `cli` distribution); they run on the user's machine,
 * from the server's working directory.
 *
 * The tools come from the generated command catalog, and each call runs
 * through `createSentrySDK().run()`, which loads only the top-level route the
 * call runs, never the whole command tree.
 *
 * Loaded only in commands mode. `@sentry/mcp-server` does not bundle command
 * handlers, so its bundle replaces this module with a stub.
 */

import {
  type CommandCall,
  CommandFailedError,
  createCommandTools,
  type ToolRegistry,
  toCommandArgs,
} from "@sentry/mcp-core/command-surface";
import { createSentrySDK, SentryError } from "../../index.js";
import type { McpServerConfig } from "./config.js";

export type CommandSurfaceSetup = {
  config: McpServerConfig;
  /** Where commands run, for DSN detection and project roots. */
  cwd: string;
  /** The session's current token, refreshed as needed. */
  getToken: () => Promise<string>;
};

/** Run one call through the CLI SDK, with JSON output and no telemetry of its own. */
async function runCall(
  setup: CommandSurfaceSetup,
  call: CommandCall,
): Promise<unknown> {
  const { config } = setup;
  const sdk = createSentrySDK({
    token: await setup.getToken(),
    url: `${config.sentryProtocol}://${config.sentryHost}`,
    ...(call.org !== undefined && { org: call.org }),
    ...(call.project !== undefined && { project: call.project }),
    cwd: setup.cwd,
    // The MCP server owns the process's Sentry client.
    telemetry: false,
  });
  try {
    // `run()` is typed for streaming flags too; the command surface refuses them.
    return await (sdk.run(...toCommandArgs(call)) as Promise<unknown>);
  } catch (error) {
    if (error instanceof SentryError) {
      throw new CommandFailedError(call.path.join(" "), error.message);
    }
    throw error;
  }
}

/** The command surface's tools, running calls through the CLI SDK. */
export function createCliCommandTools(
  setup: CommandSurfaceSetup,
): ToolRegistry {
  return createCommandTools({
    runtime: "stdio",
    readOnly: setup.config.readOnly,
    run: (call) => runCall(setup, call),
  });
}
