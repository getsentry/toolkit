/**
 * Removes the temp directories of Vitest runs (see `TEST_TMP_DIR`).
 *
 * Runs in Vitest's main process, whose PID is in the directory name.
 */

import { readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isProcessRunning } from "../src/lib/process-utils.js";
import { TEST_RUN_DIR_PREFIX } from "./constants.js";

function removeRunDir(name: string): void {
  try {
    rmSync(join(tmpdir(), name), {
      recursive: true,
      force: true,
      maxRetries: 3,
    });
  } catch {
    // A process that a test left behind can still hold a file open on
    // Windows. A later run removes the directory.
  }
}

/** Removes what crashed runs left, but nothing of a run that still works. */
export function setup(): void {
  for (const name of readdirSync(tmpdir())) {
    if (!name.startsWith(TEST_RUN_DIR_PREFIX)) {
      continue;
    }
    const pid = Number(name.slice(TEST_RUN_DIR_PREFIX.length));
    if (!isProcessRunning(pid)) {
      removeRunDir(name);
    }
  }
}

export function teardown(): void {
  removeRunDir(`${TEST_RUN_DIR_PREFIX}${process.pid}`);
}
