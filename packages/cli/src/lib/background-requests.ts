/**
 * Requests a command starts opportunistically and does not wait for, such
 * as saving a repository link. They must not keep the process running after
 * the command finishes, because a lingering process holds the terminal and
 * delays the next step of a script or CI job. `runCli` aborts them when the
 * command ends; anything they did not finish is tried again on a later run.
 *
 * A write that has started is the exception. Aborting it can't undo it, and
 * the user would never hear about the change, so `runCli` waits for it.
 *
 * @module
 */

let controller: AbortController | undefined;
const writes = new Set<Promise<void>>();

/** Signal for a background request, aborted when the command finishes. */
export function getBackgroundSignal(): AbortSignal {
  controller ??= new AbortController();
  return controller.signal;
}

/**
 * Run a write that must finish once it starts. It must not use
 * {@link getBackgroundSignal}, and needs its own timeout.
 *
 * @param write - Sends the request and reports the change
 */
export async function runBackgroundWrite(
  write: () => Promise<void>,
): Promise<void> {
  const running = write();
  writes.add(running);
  try {
    await running;
  } finally {
    writes.delete(running);
  }
}

/** Abort the background requests in flight, and wait for started writes. */
export async function endBackgroundRequests(): Promise<void> {
  controller?.abort();
  controller = undefined;
  await Promise.allSettled(writes);
}
