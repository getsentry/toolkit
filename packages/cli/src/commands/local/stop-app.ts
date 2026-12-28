/** Stop an app that a run started, with everything it started itself. */

import { type ChildProcess, execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  appIsRunning,
  isComposeStopping,
  signalApp,
} from "../../lib/child-signals.js";
import { logger } from "../../lib/logger.js";

/** Default grace period before escalating SIGTERM to SIGKILL. */
const KILL_GRACE_MS = 5000;

/**
 * How long Compose gets to stop its containers. Each one has 10 seconds by
 * default, and those that others depend on stop later. A Compose that is
 * killed leaves its containers running.
 */
export const COMPOSE_STOP_GRACE_MS = 60_000;

/** How often to check whether the app's process group has exited. */
const GROUP_POLL_MS = 50;

/**
 * Send SIGTERM, wait up to `graceMs`, then SIGKILL if still alive.
 * With its own process group the whole group is signalled, so a wrapper that
 * exited early does not leave the app it started running. Windows has no
 * groups and no SIGTERM, so there the app's process tree is ended at once.
 */
export async function gracefulKill(
  child: ChildProcess,
  ownGroup: boolean,
  graceMs = KILL_GRACE_MS,
): Promise<void> {
  if (ownGroup) {
    await stopProcessGroup(child, graceMs);
    return;
  }
  // No pid means the spawn failed: there is nothing to kill, and `close` may
  // never fire, so waiting for it would hang.
  if (child.exitCode !== null || child.pid === undefined) {
    return;
  }
  const closed = new Promise<true>((r) => child.once("close", () => r(true)));
  try {
    if (!(process.platform === "win32" && (await endProcessTree(child.pid)))) {
      child.kill("SIGTERM");
    }
  } catch (error) {
    logger.debug("Child already exited during graceful kill", error);
    return;
  }
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  const exited = await Promise.race([
    closed,
    new Promise<false>((r) => {
      graceTimer = setTimeout(() => r(false), graceMs);
    }),
  ]);
  clearTimeout(graceTimer);
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- exitCode changes while awaiting; TS keeps the earlier narrowing
  if (!exited && child.exitCode === null) {
    try {
      child.kill("SIGKILL");
    } catch (error) {
      logger.debug("Child already exited during graceful kill", error);
      return;
    }
    await closed;
  }
}

/** End a Windows process and all it started. Returns whether that worked. */
async function endProcessTree(pid: number): Promise<boolean> {
  try {
    await promisify(execFile)("taskkill", ["/T", "/F", "/PID", String(pid)], {
      windowsHide: true,
    });
    return true;
  } catch (error) {
    logger.debug(`Could not end the process tree of ${pid}`, error);
    return false;
  }
}

/** SIGTERM the app's process group, then SIGKILL whatever is left after the grace period. */
async function stopProcessGroup(
  child: ChildProcess,
  graceMs: number,
): Promise<void> {
  const pid = child.pid;
  if (pid === undefined || !appIsRunning(pid)) {
    return;
  }
  if (!isComposeStopping(child)) {
    signalApp(child, "SIGTERM", true);
  }
  if (!(await waitForAppExit(pid, graceMs))) {
    signalApp(child, "SIGKILL", true);
    await waitForAppExit(pid, KILL_GRACE_MS);
  }
  if (child.exitCode === null && child.signalCode === null) {
    await new Promise<void>((r) => child.once("close", () => r()));
  }
}

/** Wait until no process is left in the group `pid`, up to `ms`. */
async function waitForAppExit(pid: number, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (appIsRunning(pid)) {
    if (Date.now() >= deadline) {
      return false;
    }
    // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
    await new Promise((r) => setTimeout(r, GROUP_POLL_MS));
  }
  return true;
}
