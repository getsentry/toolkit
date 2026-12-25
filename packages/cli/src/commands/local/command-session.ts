/** The session that `local run` and `local serve` capture into. */

import { bold } from "../../lib/formatters/colors.js";
import { stringifyUnknown, ValidationError } from "../../lib/errors.js";
import { logger } from "../../lib/logger.js";
import {
  createLocalDaemonSession,
  hostLocalSessions,
  type LocalDaemonSession,
  releaseLocalDaemonSession,
  warnMaxEnvelopesIgnoredOnJoin,
} from "./daemon.js";
import { isLoopbackHost } from "./loopback.js";
import type { ReceiverBuffer } from "./receiver-ingest.js";
import {
  DEFAULT_PORT,
  portInUseError,
  probeLocalHealth,
  shutdownServer,
  tryListen,
} from "./server.js";
import { localDsn } from "./run-arrivals.js";
import { createSessionListener, SESSION_HEADER } from "./session-listener.js";
import { defaultSessionName } from "./session-name.js";
import { formatLocalServerUrl } from "./ui.js";

type Listener = Awaited<ReturnType<typeof tryListen>>;

/** A command's session, and where else the command listens for it. */
export type CommandSession = LocalDaemonSession & {
  /**
   * The envelopes of a session that this command holds itself. It ends with
   * the command, and other commands can't find it. Unset when the daemon holds
   * the session.
   */
  readonly ownBuffer?: ReceiverBuffer | undefined;
  /** URL this command listens on for the session, next to the session's own. */
  readonly listenUrl?: string | undefined;
  /**
   * URL of a receiver that already runs on the port, such as one in a
   * container. A run sends its events there too, so they stay together with
   * those of the services that use it.
   */
  readonly otherServer?: string | undefined;
  /** Give the session back, and stop listening for it. */
  readonly release: (options?: { discardIfEmpty?: boolean }) => Promise<void>;
};

type SessionFlags = {
  readonly session?: string | undefined;
  readonly host: string;
  readonly port?: number | undefined;
  readonly "max-envelopes"?: number | undefined;
  readonly "allowed-origin"?: readonly string[] | undefined;
};

type JoinOptions = {
  /** Serve the session's events at the listener too, as `local serve` does. */
  readonly reads?: boolean;
  /** Hold the session in the command, as one that only waits for an event. */
  readonly oneOff?: boolean;
  /** Fail when no daemon can start, as a run without a terminal must. */
  readonly needsDaemon?: boolean;
};

/**
 * Join the session of a `local run` or `local serve`: the one it names, or
 * else the open one named after its directory.
 *
 * The daemon holds it, so it outlives the command. The command holds it itself
 * when no daemon can start, and for what a daemon that others share must not
 * do: listen beyond loopback, or trust more browser origins.
 */
export async function joinCommandSession(
  flags: SessionFlags,
  cwd: string,
  { reads = false, oneOff = false, needsDaemon = false }: JoinOptions = {},
): Promise<CommandSession> {
  const port = flags.port ?? DEFAULT_PORT;
  const url = formatLocalServerUrl(flags.host, port);
  const holder = await probeLocalHealth(url, 2000);
  // The daemon takes neither.
  const opensUp =
    !isLoopbackHost(flags.host) || (flags["allowed-origin"]?.length ?? 0) > 0;
  const choosesAddress =
    opensUp || (flags.session === undefined && port !== DEFAULT_PORT);

  const create = () =>
    createLocalDaemonSession({
      maxEnvelopes: flags["max-envelopes"],
      cwd,
      host: isLoopbackHost(flags.host) ? flags.host : undefined,
      label: flags.session ?? defaultSessionName(cwd),
      // The daemon can't have the port of another server, and it outlives this
      // command, so it doesn't take a port that only this one chose.
      port:
        choosesAddress || (holder === "receiver" && !flags.session)
          ? undefined
          : flags.port,
      reuse: true,
    });

  let host: Awaited<ReturnType<typeof hostLocalSessions>> | undefined;
  let session: LocalDaemonSession | undefined;
  if (!(oneOff || opensUp)) {
    try {
      session = await create();
    } catch (error) {
      const isPortTaken =
        flags.session !== undefined && error instanceof ValidationError;
      if (needsDaemon || isPortTaken) throw error;
      logger.warn(
        `The Local daemon can't hold this session, so it ends with this command: ${stringifyUnknown(error)}`,
      );
    }
  }
  if (!session) {
    host = await hostLocalSessions();
    session = await create();
  }
  const joined = session;
  warnMaxEnvelopesIgnoredOnJoin(joined, flags["max-envelopes"]);

  // Another command can already listen on this port for the same session.
  const isServed =
    Number(new URL(joined.streamUrl).port) === port ||
    (holder === "receiver" && (await listensForSession(url, joined.id)));
  const otherServer =
    holder === "receiver" && !(isServed || flags.session || oneOff || reads)
      ? url
      : undefined;

  let listener: Listener | undefined;
  const release: CommandSession["release"] = async (options) => {
    if (listener) await shutdownServer(listener.server);
    try {
      await releaseLocalDaemonSession(joined, options);
    } finally {
      await host?.close();
    }
  };
  if (!isServed && (opensUp || ((host || choosesAddress) && !otherServer))) {
    try {
      listener = await listenForSession(joined, flags, {
        holder,
        reads,
        opensUp,
        needsPort: flags.port !== undefined && !otherServer,
      });
    } catch (error) {
      await release({ discardIfEmpty: true });
      throw error;
    }
  }
  const listenUrl = listener && formatLocalServerUrl(flags.host, listener.port);
  return {
    ...joined,
    // The session's own URLs work only from pages and machines it trusts.
    ...(opensUp &&
      listenUrl && {
        ingestUrl: `${listenUrl}/stream`,
        dsn: localDsn(`${listenUrl}/stream`),
        processUrls: false,
      }),
    ownBuffer: host?.sessionStore.getBuffer(joined.id),
    listenUrl,
    otherServer,
    release,
  };
}

/** Whether the receiver at `url` is a command's listener for session `id`. */
async function listensForSession(url: string, id: string): Promise<boolean> {
  try {
    const { headers } = await fetch(`${url}/health`, {
      signal: AbortSignal.timeout(2000),
    });
    return headers.get(SESSION_HEADER) === id;
  } catch (error) {
    logger.debug(`Could not ask ${url} for its session`, error);
    return false;
  }
}

/**
 * Listen on the address the user chose. When something else holds the default
 * port, only a session that opens up needs another one: any other already has
 * its own.
 */
async function listenForSession(
  session: LocalDaemonSession,
  flags: SessionFlags,
  {
    holder,
    reads,
    opensUp,
    needsPort,
  }: {
    holder: Awaited<ReturnType<typeof probeLocalHealth>>;
    reads: boolean;
    opensUp: boolean;
    /** Fail when the port is taken. */
    needsPort: boolean;
  },
): Promise<Listener | undefined> {
  const app = createSessionListener(session, {
    host: flags.host,
    reads,
    allowedOrigins: flags["allowed-origin"],
  });
  const port = flags.port ?? DEFAULT_PORT;
  const heldBy = holder === "daemon" ? "the Local daemon" : "another process";
  try {
    if (holder !== "none") throw portInUseError(port, heldBy);
    return await tryListen(app, port, flags.host, { retries: 0 });
  } catch (error) {
    if (needsPort || !(error instanceof ValidationError)) throw error;
    const listener = opensUp
      ? await tryListen(app, 0, flags.host, { retries: 0 })
      : undefined;
    const ownPort = listener?.port ?? new URL(session.streamUrl).port;
    logger.info(
      `Port ${port} is held by ${heldBy}, so this command listens on port ${bold(String(ownPort))} instead. SDKs that hard-code ${port} won't reach it; make sure they read SENTRY_SPOTLIGHT.`,
    );
    return listener;
  }
}
