/**
 * Requests a command starts opportunistically and does not wait for, such
 * as saving a repository link. They must not keep the process running after
 * the command finishes, because a lingering process holds the terminal and
 * delays the next step of a script or CI job. `runCli` aborts them when the
 * command ends; anything they did not finish is tried again on a later run.
 *
 * @module
 */

let controller: AbortController | undefined;

/** Signal for a background request, aborted when the command finishes. */
export function getBackgroundSignal(): AbortSignal {
  controller ??= new AbortController();
  return controller.signal;
}

/** Abort every background request still in flight. */
export function abortBackgroundRequests(): void {
  controller?.abort();
  controller = undefined;
}
