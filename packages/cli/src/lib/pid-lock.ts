/**
 * PID lock files shared by the upgrade lock (`binary.ts`) and the auth
 * refresh lock (`db/auth-refresh-lock.ts`).
 *
 * A lock is a file created with `wx`, so only one process can create it, and
 * its content starts with the holder's PID. Each caller decides what to do
 * with a lock that another process holds: the upgrade fails at once, and a
 * refresh waits. Kept as a leaf module, like `process-utils.ts`, so neither
 * caller pulls in the other's module graph.
 */

import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { isProcessRunning } from "./process-utils.js";

/**
 * Create the lock file with `content`.
 *
 * @returns false when the lock already exists
 */
export function createLockFile(lockPath: string, content: string): boolean {
  try {
    writeFileSync(lockPath, content, { flag: "wx" });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }
    return false;
  }
}

/**
 * The PID at the start of a lock's content.
 *
 * @returns undefined when the lock is gone or does not start with a PID
 */
export function readLockPid(lockPath: string): number | undefined {
  let content: string;
  try {
    content = readFileSync(lockPath, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return;
    }
    throw error;
  }
  const pid = Number.parseInt(content, 10);
  return Number.isInteger(pid) && pid > 0 ? pid : undefined;
}

/** Whether the lock names a PID whose process is still running. */
export function isLockHolderRunning(pid: number | undefined): boolean {
  return pid !== undefined && isProcessRunning(pid);
}

/** Remove the lock file. A lock that is already gone is not an error. */
export function removeLockFile(lockPath: string): void {
  try {
    unlinkSync(lockPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
}
