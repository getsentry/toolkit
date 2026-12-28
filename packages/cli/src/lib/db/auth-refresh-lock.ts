/**
 * Cross-process lock around OAuth token refresh, one lock per account.
 *
 * Sentry rotates the refresh token on every refresh and replaces the access
 * token in place, so two processes that refresh the same credential race:
 * Sentry rejects the second with `invalid_grant`, or while the first is still
 * in flight. Refreshing only while holding the account's lock, and checking
 * the stored row first, lets the second process use the first one's tokens
 * instead.
 */

import { randomUUID } from "node:crypto";
import { readFileSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { logger } from "../logger.js";
import {
  createLockFile,
  isLockHolderRunning,
  readLockPid,
  removeLockFile,
} from "../pid-lock.js";
import { hashIdentity } from "./identity-hash.js";
import { getConfigDir } from "./index.js";

const log = logger.withTag("auth");

/** Path of the refresh lock for one stored account. */
export function authRefreshLockPath(accountId: string): string {
  const key = hashIdentity("auth-refresh-lock", accountId).slice(0, 16);
  return join(getConfigDir(), `auth-refresh-${key}.lock`);
}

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
  const pid = readLockPid(lockPath);
  return pid !== undefined && !isLockHolderRunning(pid);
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
  if (createLockFile(lockPath, owner)) {
    return true;
  }
  // Two waiters that find the same stale lock can each remove it, so one can
  // delete the lock the other just created. Both then refresh, as with no
  // lock at all; it takes a crashed holder and two simultaneous waiters.
  try {
    if (isStaleLock(lockPath)) {
      removeLockFile(lockPath);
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
 * Refresh one account's tokens while holding its refresh lock.
 *
 * `reuse` returns the tokens that another process stored for the account,
 * or undefined while the account still needs a refresh. While another
 * process holds the lock, this polls `reuse` rather than queueing for the
 * lock, so it returns the holder's tokens once they are stored. It calls
 * `refresh` only when `reuse` finds nothing after it takes the lock.
 *
 * Refreshes without the lock when the lock file can't be created (for
 * example, a read-only config directory), or when another process holds it
 * for longer than {@link MAX_WAIT_MS}.
 */
export async function withAuthRefreshLock<T>(
  accountId: string,
  reuse: () => T | undefined,
  refresh: () => Promise<T>,
): Promise<T> {
  const lockPath = authRefreshLockPath(accountId);
  const owner = `${process.pid}:${randomUUID()}`;
  const deadline = Date.now() + MAX_WAIT_MS;
  let acquired = false;
  while (true) {
    try {
      acquired = tryAcquire(lockPath, owner);
    } catch (error) {
      log.debug("Could not take the auth refresh lock", error);
      break;
    }
    if (acquired) {
      break;
    }
    const reused = reuse();
    if (reused !== undefined) {
      return reused;
    }
    if (Date.now() >= deadline) {
      break;
    }
    // oxlint-disable-next-line no-await-in-loop -- polling until the holder stores its tokens
    await sleep(POLL_INTERVAL_MS);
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
    return reuse() ?? (await refresh());
  } finally {
    clearInterval(heartbeat);
    // Another process may have taken the lock over; leave its lock alone.
    if (acquired && ownsLock(lockPath, owner)) {
      removeLockFile(lockPath);
    }
  }
}
