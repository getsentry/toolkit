/**
 * In-memory lifecycle and isolation for Local control-plane sessions.
 *
 * Session metadata and envelopes intentionally disappear when the daemon exits.
 */

import { randomBytes } from "node:crypto";
import type { InferOutput } from "valibot";
import type {
  LocalProcess,
  LocalSessionSchema,
} from "../../output-schemas/local.js";
import {
  isAlive,
  type ReportedProcess,
  stopLeftovers,
} from "./leftover-apps.js";
import type { ReceiverBuffer } from "./receiver-ingest.js";
import {
  createLocalRetentionBuffer,
  type LocalRetentionBuffer,
  validateMaxEnvelopes,
} from "./retention-buffer.js";
import { DEFAULT_MAX_ENVELOPES } from "./retention-limits.js";
import { uuidv7 } from "uuidv7";
import type {
  LocalProcessCommand,
  LocalSessionEvent,
} from "./viewer-protocol.js";

/** Retained sessions remain queryable for three hours after closing. */
export const SESSION_RETENTION_MS = 3 * 60 * 60 * 1000;

/**
 * How long a lease may go without one of the run's stream connections before
 * it is dropped. A run opens its stream right after it takes the lease, and
 * reconnects within seconds when the stream drops, so only a run that died
 * stays away this long.
 */
export const LEASE_GRACE_MS = 15 * 1000;

/** When to check whether a run whose stream ended was killed. */
const KILLED_RUN_CHECK_MS = 1000;

/** Open lease or a closed session retained for later queries. */
export type LocalSessionState = LocalSession["state"];

/** Public session metadata, excluding telemetry buffers and leases. */
export type LocalSession = Readonly<InferOutput<typeof LocalSessionSchema>>;

/** What {@link LocalSessionStore.restartProcess} did. */
export type LocalProcessRestart =
  | { status: "sent"; process: LocalProcess }
  | { status: "not-found" }
  | { status: "ambiguous" }
  | { status: "unreachable" };

/**
 * A run's hold on a session, with its open stream connections, the processes
 * it reported, and the listeners that pass commands on to it.
 */
type Lease = {
  connections: number;
  idleSince: number;
  processes: ReportedProcess[];
  /** Runs while the apps of a run that was killed are being stopped. */
  cleanup?: Promise<ReportedProcess[]> | undefined;
  commands: Set<(command: LocalProcessCommand) => void>;
};

type StoredSession = LocalSession & {
  buffer: ReceiverBuffer;
  retention: LocalRetentionBuffer;
  /**
   * Leases of the runs that joined through `acquire`, by lease ID, with the
   * run's open stream connections. A lease with none since `idleSince` for
   * {@link LEASE_GRACE_MS} is dropped, so a killed run cannot hold the
   * session open, while a run whose stream reconnects keeps it.
   */
  leases: Map<string, Lease>;
  /** Created by `acquire`, so its last lease closes it. */
  closesWithLeases: boolean;
};

/** Session label, working directory, and optional retry idempotency key. */
export type CreateLocalSessionInput = {
  readonly clientId?: string | undefined;
  readonly label: string;
  readonly cwd: string;
  readonly maxEnvelopes?: number | undefined;
};

/** `code` of the control plane's 409 body for an ambiguous session name. */
export const AMBIGUOUS_SESSION_CODE = "ambiguous_session";

/**
 * Response header naming the session a shared name resolved to for a read,
 * as JSON `{ id, others: [{ id, createdAt }], more? }`. `others` lists at most
 * {@link SESSION_CHOICE_LIMIT} of the other open sessions and `more` counts
 * the rest, which keeps the header small however many runs were left open.
 */
export const SESSION_CHOICE_HEADER = "X-Sentry-Local-Session-Choice";

/** Most other open sessions that {@link SESSION_CHOICE_HEADER} names. */
export const SESSION_CHOICE_LIMIT = 5;

/**
 * The session a reference resolved to and the other open sessions that share
 * its name; `others` is empty for a session ID or a name with one open session.
 */
export type LocalSessionChoice = {
  readonly session: LocalSession;
  readonly others: LocalSession[];
};

/** In-memory session lifecycle and access to isolated telemetry buffers. */
export type LocalSessionStore = {
  create: (input: CreateLocalSessionInput) => LocalSession;
  /**
   * Join the newest open session with this label, or create one, and take a
   * lease on it. A session that `acquire` created closes when its last lease
   * is released; one made by `create` stays open until `close`.
   */
  acquire: (input: CreateLocalSessionInput) => {
    session: LocalSession;
    reused: boolean;
    leaseId: string;
  };
  /**
   * Count a stream connection of the lease's run. Returns false for a lease
   * the session doesn't hold.
   */
  attachLease: (id: string, leaseId: string) => boolean;
  /**
   * End a stream connection counted by {@link attachLease}. When it was the
   * last one, the lease is dropped unless the run reconnects within
   * {@link LEASE_GRACE_MS}.
   */
  detachLease: (id: string, leaseId: string) => void;
  /**
   * Replace the processes a lease's run reports. Returns false for a lease
   * the session doesn't hold.
   */
  setProcesses: (
    id: string,
    leaseId: string,
    processes: ReportedProcess[],
  ) => boolean;
  /**
   * The processes of every run in the session, in lease order; a name a
   * connected run reports hides the same name of a run that lost its stream.
   */
  listProcesses: (reference: string) => LocalProcess[];
  /**
   * Stop what the session's background runs left behind if they were killed.
   * The run of a process that could not be confirmed keeps its lease, so the
   * process stays listed.
   */
  cleanUpKilledRuns: (reference: string) => Promise<void>;
  /**
   * Pass commands for the lease's run to `listener` while the run's stream
   * is open. Returns the unsubscribe function.
   */
  onLeaseCommand: (
    id: string,
    leaseId: string,
    listener: (command: LocalProcessCommand) => void,
  ) => () => void;
  /** Ask the run that started the process `name` to restart it. */
  restartProcess: (reference: string, name: string) => LocalProcessRestart;
  /** Give back a lease, closing a session that runs created with its last. */
  release: (id: string, leaseId: string) => LocalSession;
  /**
   * Remove a session that runs created, that closed with its last lease, and
   * that holds no envelope. Call it only after the session's receiver has
   * drained, so an ingest admitted before the close is not lost. Returns
   * whether the session was removed.
   */
  discardIfEmpty: (id: string) => boolean;
  setMaxEnvelopes: (reference: string, value: number) => Promise<LocalSession>;
  getRetention: (reference: string) => LocalRetentionBuffer;
  close: (reference: string) => LocalSession;
  reset: (reference: string) => void;
  subscribe: (
    reference: string,
    listener: (event: LocalSessionEvent) => void,
  ) => () => void;
  getBuffer: (reference: string) => ReceiverBuffer;
  list: () => LocalSession[];
  /**
   * Call `listener` with every session after one is created, closed, or
   * removed, like the store's `onChange`. Returns the unsubscribe function.
   */
  watch: (listener: (sessions: LocalSession[]) => void) => () => void;
  pruneExpired: () => string[];
  recordActivity: (reference: string) => LocalSession;
  /** Resolve a session ID or name; see {@link LocalSessionChoice}. */
  choose: (reference: string) => LocalSessionChoice;
  resolve: (reference: string) => LocalSession;
};

/** Newest first; the ID breaks ties between sessions created together. */
function newestFirst(left: LocalSession, right: LocalSession): number {
  return right.createdAt - left.createdAt || (left.id < right.id ? 1 : -1);
}

function toPublicSession(session: StoredSession): LocalSession {
  const {
    buffer: _buffer,
    retention: _retention,
    leases: _leases,
    closesWithLeases: _closesWithLeases,
    ...publicSession
  } = session;
  return publicSession;
}

/**
 * The processes of a session's runs, each with the lease that reported it.
 * A run that lost its stream keeps its lease for {@link LEASE_GRACE_MS}, but
 * a name that a connected run also reports is that run's, so a run that
 * replaces a disconnected one takes over its process names at once.
 */
function currentProcesses(
  session: StoredSession,
): { lease: Lease; process: ReportedProcess }[] {
  const leases = [...session.leases.values()];
  const connected = new Set(
    leases
      .filter(({ connections }) => connections > 0)
      .flatMap(({ processes }) => processes.map(({ name }) => name)),
  );
  return leases.flatMap((lease) =>
    lease.processes
      .filter(({ name }) => lease.connections > 0 || !connected.has(name))
      .map((process) => ({ lease, process })),
  );
}

/**
 * Build a session store with injectable time for deterministic lifecycle tests.
 *
 * @param onChange - Called with every session after one is created, closed,
 *   or expires; not on activity, which every ingested envelope records
 */
export function createLocalSessionStore({
  now = Date.now,
  onChange,
}: {
  now?: () => number;
  onChange?: (sessions: LocalSession[]) => void;
} = {}): LocalSessionStore {
  const sessions = new Map<string, StoredSession>();
  const clientSessions = new Map<string, string>();
  const listeners = new Map<string, Set<(event: LocalSessionEvent) => void>>();
  const notify = (id: string, event: LocalSessionEvent) => {
    for (const listener of listeners.get(id) ?? []) listener(event);
  };

  const list = () =>
    Array.from(sessions.values(), toPublicSession).sort(
      (left, right) => right.lastActivityAt - left.lastActivityAt,
    );
  const watchers = new Set<(sessions: LocalSession[]) => void>();
  const changed = () => {
    const current = list();
    onChange?.(current);
    for (const watcher of watchers) watcher(current);
  };

  /**
   * Resolve a session ID, or a name to the newest of its open sessions, or to
   * its newest session when none is open. Names repeat because a run that
   * finds no open session with its name creates one.
   */
  const chooseStored = (
    reference: string,
  ): { session: StoredSession; others: StoredSession[] } => {
    const byId = sessions.get(reference);
    if (byId) {
      return { session: byId, others: [] };
    }
    const named = [...sessions.values()]
      .filter((session) => session.label === reference)
      .sort(newestFirst);
    const open = named.filter((session) => session.state === "open");
    const [session] = open.length > 0 ? open : named;
    if (!session) {
      throw new Error(`Local session "${reference}" was not found.`);
    }
    return { session, others: open.filter((other) => other !== session) };
  };
  const resolveStored = (reference: string): StoredSession =>
    chooseStored(reference).session;

  const update = (
    session: StoredSession,
    changes: Partial<
      Omit<StoredSession, "id" | "label" | "cwd" | "createdAt" | "buffer">
    >,
  ): StoredSession => {
    const next = { ...session, ...changes };
    sessions.set(next.id, next);
    return next;
  };

  const createStored = (
    {
      clientId,
      label,
      cwd,
      maxEnvelopes = DEFAULT_MAX_ENVELOPES,
    }: CreateLocalSessionInput,
    leased: boolean,
  ): StoredSession => {
    const timestamp = now();
    const retention = createLocalRetentionBuffer(maxEnvelopes);
    const session: StoredSession = {
      id: uuidv7(),
      clientId,
      label,
      cwd,
      createdAt: timestamp,
      lastActivityAt: timestamp,
      state: "open",
      buffer: retention.buffer,
      retention,
      maxEnvelopes,
      leases: new Map(),
      closesWithLeases: leased,
    };
    sessions.set(session.id, session);
    if (clientId) {
      clientSessions.set(clientId, session.id);
    }
    changed();
    return session;
  };

  const closeStored = (session: StoredSession): StoredSession => {
    if (session.state === "retained") return session;
    const timestamp = now();
    const closed = update(session, {
      state: "retained",
      lastActivityAt: timestamp,
      expiresAt: timestamp + SESSION_RETENTION_MS,
    });
    notify(session.id, { state: "retained", expiresAt: closed.expiresAt });
    changed();
    return closed;
  };

  const removeStored = (id: string) => {
    const session = sessions.get(id);
    if (session?.clientId && clientSessions.get(session.clientId) === id) {
      clientSessions.delete(session.clientId);
    }
    sessions.delete(id);
    listeners.delete(id);
  };

  /** Check for idle leases once the grace for one starting now is over. */
  const scheduleLeaseCheck = () => {
    setTimeout(dropStaleLeases, LEASE_GRACE_MS + 100).unref();
  };

  const takeLease = (session: StoredSession): string => {
    const leaseId = randomBytes(16).toString("base64url");
    session.leases.set(leaseId, {
      connections: 0,
      idleSince: now(),
      processes: [],
      commands: new Set(),
    });
    scheduleLeaseCheck();
    return leaseId;
  };

  /** Close a session that runs created once none of them holds it. */
  const closeIfUnleased = (session: StoredSession): StoredSession =>
    session.state === "open" &&
    session.closesWithLeases &&
    session.leases.size === 0
      ? closeStored(session)
      : session;

  /** Whether the lease's run is a background one that ended without release. */
  const wasKilled = ({ processes }: Lease): boolean => {
    const runPid = processes[0]?.runPid;
    return runPid !== undefined && !isAlive(runPid);
  };

  const cleanUpKilledRuns = async (session: StoredSession): Promise<void> => {
    const killed = [...session.leases].filter(([, lease]) => wasKilled(lease));
    await Promise.all(
      killed.map(async ([leaseId, lease]) => {
        const lastSeen = lease.connections > 0 ? now() : lease.idleSince;
        lease.cleanup ??= stopLeftovers(lease.processes, lastSeen).finally(
          () => {
            lease.cleanup = undefined;
          },
        );
        lease.processes = await lease.cleanup;
        if (lease.processes.length === 0) session.leases.delete(leaseId);
      }),
    );
    const current = sessions.get(session.id);
    if (current && killed.length > 0) closeIfUnleased(current);
  };

  /** Drop leases whose run has had no stream for the grace, as when killed. */
  function dropStaleLeases() {
    const cutoff = now() - LEASE_GRACE_MS;
    for (const session of sessions.values()) {
      let dropped = false;
      for (const [leaseId, lease] of session.leases) {
        if (lease.connections > 0 || lease.idleSince > cutoff) continue;
        if (wasKilled(lease)) {
          void cleanUpKilledRuns(session);
        } else {
          session.leases.delete(leaseId);
          dropped = true;
        }
      }
      if (dropped) closeIfUnleased(session);
    }
  }

  return {
    create(input) {
      validateMaxEnvelopes(input.maxEnvelopes ?? DEFAULT_MAX_ENVELOPES);
      const existingId = input.clientId
        ? clientSessions.get(input.clientId)
        : undefined;
      if (existingId) {
        return toPublicSession(resolveStored(existingId));
      }
      return toPublicSession(createStored(input, false));
    },
    acquire(input) {
      validateMaxEnvelopes(input.maxEnvelopes ?? DEFAULT_MAX_ENVELOPES);
      dropStaleLeases();
      const [open] = [...sessions.values()]
        .filter(
          (session) =>
            session.label === input.label && session.state === "open",
        )
        .sort(newestFirst);
      const session = open ?? createStored(input, true);
      return {
        leaseId: takeLease(session),
        session: toPublicSession(session),
        reused: open !== undefined,
      };
    },
    attachLease(id, leaseId) {
      const lease = resolveStored(id).leases.get(leaseId);
      if (lease) lease.connections += 1;
      return lease !== undefined;
    },
    detachLease(id, leaseId) {
      const lease = sessions.get(id)?.leases.get(leaseId);
      if (!lease || lease.connections === 0) {
        return;
      }
      lease.connections -= 1;
      if (lease.connections === 0) {
        lease.idleSince = now();
        scheduleLeaseCheck();
        setTimeout(() => {
          const session = sessions.get(id);
          if (session) void cleanUpKilledRuns(session);
        }, KILLED_RUN_CHECK_MS).unref();
      }
    },
    setProcesses(id, leaseId, processes) {
      const lease = sessions.get(id)?.leases.get(leaseId);
      if (lease) lease.processes = processes;
      return lease !== undefined;
    },
    listProcesses(reference) {
      return currentProcesses(resolveStored(reference)).map(
        ({ process: { startId: _startId, ...process } }) => process,
      );
    },
    cleanUpKilledRuns(reference) {
      return cleanUpKilledRuns(resolveStored(reference));
    },
    onLeaseCommand(id, leaseId, listener) {
      const commands = sessions.get(id)?.leases.get(leaseId)?.commands;
      commands?.add(listener);
      return () => commands?.delete(listener);
    },
    restartProcess(reference, name) {
      const session = resolveStored(reference);
      const holders = currentProcesses(session).filter(
        ({ process }) => process.name === name,
      );
      const [holder] = holders;
      if (!holder) return { status: "not-found" };
      if (holders.length > 1) return { status: "ambiguous" };
      // A run that reconnects can hold a second stream for a moment; only
      // the newest one passes the command on, so it restarts once.
      const listener = [...holder.lease.commands].at(-1);
      if (!listener) return { status: "unreachable" };
      listener({ action: "restart", name });
      return { status: "sent", process: holder.process };
    },
    release(id, leaseId) {
      const session = resolveStored(id);
      session.leases.delete(leaseId);
      return toPublicSession(closeIfUnleased(session));
    },
    discardIfEmpty(id) {
      const session = sessions.get(id);
      if (
        session?.state !== "retained" ||
        !session.closesWithLeases ||
        session.leases.size > 0 ||
        session.buffer.read({ all: true }).length > 0
      ) {
        return false;
      }
      removeStored(id);
      changed();
      return true;
    },
    getRetention(reference) {
      return resolveStored(reference).retention;
    },
    async setMaxEnvelopes(reference, value) {
      const session = resolveStored(reference);
      await session.retention.resize(value);
      return toPublicSession(
        update(resolveStored(session.id), { maxEnvelopes: value }),
      );
    },
    close(reference) {
      return toPublicSession(closeStored(resolveStored(reference)));
    },
    reset(reference) {
      const session = resolveStored(reference);
      session.buffer.clear();
      notify(session.id, {
        state: session.state,
        action: "reset",
        ...(session.expiresAt !== undefined && {
          expiresAt: session.expiresAt,
        }),
      });
    },
    subscribe(reference, listener) {
      const session = resolveStored(reference);
      let subscriptions = listeners.get(session.id);
      if (!subscriptions)
        listeners.set(session.id, (subscriptions = new Set()));
      subscriptions.add(listener);
      return () => {
        subscriptions.delete(listener);
        if (subscriptions.size === 0) listeners.delete(session.id);
      };
    },
    getBuffer(reference) {
      return resolveStored(reference).buffer;
    },
    list,
    watch(listener) {
      watchers.add(listener);
      return () => {
        watchers.delete(listener);
      };
    },
    pruneExpired() {
      dropStaleLeases();
      const timestamp = now();
      const expired = [...sessions.values()]
        .filter(
          (session) =>
            session.state === "retained" &&
            session.expiresAt !== undefined &&
            session.expiresAt <= timestamp,
        )
        .map((session) => session.id);
      for (const id of expired) removeStored(id);
      if (expired.length > 0) {
        changed();
      }
      return expired;
    },
    recordActivity(reference) {
      const session = resolveStored(reference);
      if (session.state === "retained") return toPublicSession(session);
      return toPublicSession(update(session, { lastActivityAt: now() }));
    },
    choose(reference) {
      const { session, others } = chooseStored(reference);
      return {
        session: toPublicSession(session),
        others: others.map(toPublicSession),
      };
    },
    resolve(reference) {
      return toPublicSession(resolveStored(reference));
    },
  };
}
