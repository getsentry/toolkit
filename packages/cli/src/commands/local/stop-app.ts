/** Stop an app that a run started, with everything it started itself. */

import { type ChildProcess, execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { appIsRunning, signalProcessGroup } from "../../lib/child-signals.js";
import { logger } from "../../lib/logger.js";

/** Grace period before escalating SIGTERM to SIGKILL. */
const KILL_GRACE_MS = 5000;

/** How often to check whether the app's process group has exited. */
const GROUP_POLL_MS = 50;

/**
 * Send SIGTERM, wait up to {@link KILL_GRACE_MS}, then SIGKILL if still alive.
 * With its own process group the whole group is signalled, so a wrapper that
 * exited early does not leave the app it started running. Windows can't ask
 * an app to stop, so there its process tree is ended at once.
 */
export async function gracefulKill(
  child: ChildProcess,
  ownGroup: boolean,
): Promise<void> {
  // No pid means the spawn failed: there is nothing to kill, and `close` may
  // never fire, so waiting for it would hang.
  if (child.pid === undefined) {
    return;
  }
  if (ownGroup) {
    if (!appIsRunning(child.pid)) {
      return;
    }
    await stopProcessGroup(child.pid);
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise<void>((r) => child.once("close", () => r()));
    }
    return;
  }
  if (child.exitCode !== null) {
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
  const exited = await Promise.race([
    closed,
    sleep(KILL_GRACE_MS, false, { ref: false }),
  ]);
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

/** SIGTERM the process group `pid`, then SIGKILL what is left after the grace period. */
export async function stopProcessGroup(pid: number): Promise<void> {
  signalProcessGroup(pid, "SIGTERM");
  if (!(await waitForAppExit(pid, KILL_GRACE_MS))) {
    signalProcessGroup(pid, "SIGKILL");
    await waitForAppExit(pid, KILL_GRACE_MS);
  }
}

/** End a Windows process and all it started. Returns whether that worked. */
export async function endProcessTree(pid: number): Promise<boolean> {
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

/** Wait until no process is left in the group `pid`, up to `ms`. */
async function waitForAppExit(pid: number, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (appIsRunning(pid)) {
    if (Date.now() >= deadline) {
      return false;
    }
    // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
    await sleep(GROUP_POLL_MS);
  }
  return true;
}
