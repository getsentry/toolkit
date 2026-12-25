/**
 * The full `sentry` CLI: every command. Each run loads only the command it
 * runs where it can (see `app-for-args.ts`).
 *
 * Run by `bin.ts`, the CLI entry point of the npm package and the standalone
 * binary. Shell completion never gets here: both run `complete-bin.ts`
 * instead. The `@sentry/mcp-server` bundle runs a smaller
 * application instead (`mcp-server.ts`), so nothing there imports this file.
 */

import type { CliEntry } from "./cli.js";

export const SENTRY_CLI: CliEntry = {
  loadApp: async (args) => {
    const [
      { loadAppForArgs },
      { setLocalServerLocator },
      { runningDaemonUrl },
    ] = await Promise.all([
      import("./app-for-args.js"),
      import("./lib/local-server.js"),
      import("./commands/local/server-url.js"),
    ]);
    // Organization `@local` reads the Local daemon, which only this CLI finds.
    setLocalServerLocator(runningDaemonUrl);
    return await loadAppForArgs(args);
  },
};
