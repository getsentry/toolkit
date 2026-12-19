/**
 * Base URL of the running Local daemon, for organization `local`
 * (`lib/local-server.ts`). The CLI app registers it at startup; the daemon's
 * modules load only when a command reads organization `local`.
 */
export async function runningDaemonUrl(): Promise<string | undefined> {
  const [{ getRunningLocalDaemon }, { formatLocalServerUrl }] =
    await Promise.all([import("./daemon.js"), import("./ui.js")]);
  const daemon = await getRunningLocalDaemon();
  return daemon ? formatLocalServerUrl(daemon.host, daemon.port) : undefined;
}
