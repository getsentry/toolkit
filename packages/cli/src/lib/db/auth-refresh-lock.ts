/**
 * Cross-process lock around OAuth token refresh.
 *
 * Sentry rotates the refresh token on every refresh and replaces the access
 * token in place, so two processes that refresh the same credential race:
 * Sentry rejects the second with `invalid_grant`, or while the first is still
 * in flight. Refreshing only while holding this lock, and re-reading the
 * stored row once it is held, lets the second process use the first one's
 * tokens instead.
 */

import { randomUUID } from "node:crypto";
import {
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { logger } from "../logger.js";
import { isProcessRunning } from "../process-utils.js";
import { getConfigDir } from "./index.js";

const log = logger.withTag("auth");

export const AUTH_REFRESH_LOCK_FILENAME = "auth-refresh.lock";

/**
 * A lock that its holder has not touched for this long is stale, also when
 * its PID now belongs to another process.
 */
export const STALE_LOCK_MS = 60_000;

/** How often the holder touches the lock, so a slow refresh never looks stale. */
const HEARTBEAT_MS = 10_000;

/** After this long, refresh without the lock rather than block the command. */
const MAX_WAIT_MS = 30_000;

const POLL_INTERVAL_MS = 50;

function isStaleLock(lockPath: string): boolean {
  if (Date.now() - statSync(lockPath).mtimeMs > STALE_LOCK_MS) {
    return true;
  }
  const pid = Number.parseInt(readFileSync(lockPath, "utf-8"), 10);
  return Number.isInteger(pid) && pid > 0 && !isProcessRunning(pid);
}

function ownsLock(lockPath: string, owner: string): boolean {
  try {
    return readFileSync(lockPath, "utf-8") === owner;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      log.debug("Could not read the auth refresh lock", error);
    }
    return false;
  }
}

/** Returns true when this call created the lock. */
function tryAcquire(lockPath: string, owner: string): boolean {
  try {
    writeFileSync(lockPath, owner, { flag: "wx", mode: 0o600 });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }
  }
  // Two waiters that find the same stale lock can each remove it, so one can
  // delete the lock the other just created. Both then refresh, as with no
  // lock at all; it takes a crashed holder and two simultaneous waiters.
  try {
    if (isStaleLock(lockPath)) {
      rmSync(lockPath, { force: true });
    }
  } catch (error) {
    // ENOENT: the holder released the lock after our create failed.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
  return false;
}

/**
 * Run `fn` while holding the refresh lock.
 *
 * Runs `fn` without the lock when the lock file can't be created (for
 * example, a read-only config directory), or when another process holds it
 * for longer than {@link MAX_WAIT_MS}.
 */
export async function withAuthRefreshLock<T>(fn: () => Promise<T>): Promise<T> {
  const lockPath = join(getConfigDir(), AUTH_REFRESH_LOCK_FILENAME);
  const owner = `${process.pid}:${randomUUID()}`;
  const deadline = Date.now() + MAX_WAIT_MS;
  let acquired = false;
  try {
    for (;;) {
      acquired = tryAcquire(lockPath, owner);
      if (acquired || Date.now() >= deadline) {
        break;
      }
      // oxlint-disable-next-line no-await-in-loop -- polling until the holder releases the lock
      await sleep(POLL_INTERVAL_MS);
    }
  } catch (error) {
    log.debug("Could not take the auth refresh lock", error);
  }
  if (!acquired) {
    log.debug("Refreshing the auth token without the refresh lock");
  }
  const heartbeat = acquired
    ? setInterval(() => {
        if (ownsLock(lockPath, owner)) {
          const now = new Date();
          utimesSync(lockPath, now, now);
        }
      }, HEARTBEAT_MS).unref()
    : undefined;
  try {
    return await fn();
  } finally {
    clearInterval(heartbeat);
    // Another process may have taken the lock over; leave its lock alone.
    if (acquired && ownsLock(lockPath, owner)) {
      rmSync(lockPath, { force: true });
    }
  }
}
