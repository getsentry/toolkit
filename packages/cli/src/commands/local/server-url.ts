/**
 * Base URL of the running Local daemon, for organization `@local`
 * (`lib/local-server.ts`). The `sentry` CLI registers it (`sentry-cli.ts`); the daemon's
 * modules load only when a command reads organization `@local`.
 */
export async function runningDaemonUrl(): Promise<string | undefined> {
  const [{ getRunningLocalDaemon }, { formatLocalServerUrl }] =
    await Promise.all([import("./daemon.js"), import("./ui.js")]);
  const daemon = await getRunningLocalDaemon();
  return daemon ? formatLocalServerUrl(daemon.host, daemon.port) : undefined;
}
