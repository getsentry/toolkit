/**
 * Find the apps that a background run left behind when it was killed. They
 * are only reported: a PID can belong to another process by then, so ending
 * one is for the user to decide. On Windows the shell that a run started dies
 * with it, so an app under that shell isn't found.
 */

import { isProcessRunning } from "../../lib/process-utils.js";
import type { LocalProcess } from "../../output-schemas/local.js";

/** Whether a process's run is a background one that is gone. */
export function lostItsRun({ runPid }: LocalProcess): boolean {
  return runPid !== undefined && !isProcessRunning(runPid);
}

/** The processes that still run although their run is gone. */
export function leftoversOf(
  processes: readonly LocalProcess[],
): LocalProcess[] {
  return processes.filter(
    (process) =>
      process.pid !== undefined &&
      lostItsRun(process) &&
      isProcessRunning(process.pid),
  );
}

/** Say which processes still run, and how to stop them. */
export function describeLeftovers(leftovers: readonly LocalProcess[]): string {
  const names = leftovers.map(({ name, pid }) => `${name} (PID ${pid})`);
  // Each leads its own process group, so this also stops what it started.
  const stop = leftovers.map(({ pid }) => `kill -- -${pid}`);
  return `Still running: ${names.join(", ")}. The background run that started it was killed. Check that the PID is still your app, then stop it with: ${stop.join("; ")}`;
}
