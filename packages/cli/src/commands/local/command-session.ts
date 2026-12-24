/** The daemon session that `local run` and `local serve` capture into. */

import { stringifyUnknown } from "../../lib/errors.js";
import { logger } from "../../lib/logger.js";
import {
  createLocalDaemonSession,
  type LocalDaemonSession,
  warnMaxEnvelopesIgnoredOnJoin,
} from "./daemon.js";
import { isLoopbackHost } from "./loopback.js";
import { DEFAULT_PORT } from "./server.js";
import { defaultSessionName } from "./session-name.js";

/**
 * Join the session of a `local run` or `local serve`: the one it names, or
 * else the open one named after its directory. Returns undefined when it has
 * to start a receiver of its own instead. The daemon listens only on loopback,
 * at a port that the first command chose, and takes no listed origins, and a
 * command that needs no session works without a daemon too.
 */
export async function joinCommandSession(
  flags: {
    readonly session?: string | undefined;
    readonly host: string;
    readonly port?: number | undefined;
    readonly "max-envelopes"?: number | undefined;
    readonly "allowed-origin"?: readonly string[] | undefined;
  },
  cwd: string,
): Promise<LocalDaemonSession | undefined> {
  const needsReceiver =
    !isLoopbackHost(flags.host) ||
    (flags.port ?? DEFAULT_PORT) !== DEFAULT_PORT ||
    (flags["allowed-origin"]?.length ?? 0) > 0;
  if (flags.session === undefined && needsReceiver) return undefined;
  let session: LocalDaemonSession;
  try {
    session = await createLocalDaemonSession({
      maxEnvelopes: flags["max-envelopes"],
      cwd,
      host: flags.host,
      label: flags.session ?? defaultSessionName(cwd),
      port: flags.port,
      reuse: true,
    });
  } catch (error) {
    if (flags.session !== undefined) throw error;
    logger.warn(
      `Could not start a session, so events are gone when this command stops: ${stringifyUnknown(error)}`,
    );
    return undefined;
  }
  warnMaxEnvelopesIgnoredOnJoin(session, flags["max-envelopes"]);
  return session;
}
