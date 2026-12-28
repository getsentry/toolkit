/**
 * Shared test constants.
 *
 * This file must have NO imports from src/ so that preload.ts can
 * safely import it before the test environment is fully initialized.
 */

import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Prefix of each Vitest run's directory under the OS temp dir. The PID of
 * the run's main process follows it.
 */
export const TEST_RUN_DIR_PREFIX = "sentry-cli-test-run-";

/**
 * Directory for all test artifacts of one Vitest worker.
 *
 * `preload.ts` wipes it before each test file. It is keyed by the run, which
 * is the worker's parent process, and by `VITEST_POOL_ID`, so neither another
 * worker nor another run on the same machine wipes it while a test uses it.
 *
 * Tests can create fixed-name subdirs under it (e.g. `upgrade-lock-test`).
 * `global-setup.ts` removes the run's directory at the end.
 */
export const TEST_TMP_DIR = join(
  tmpdir(),
  `${TEST_RUN_DIR_PREFIX}${process.ppid}`,
  `w${process.env["VITEST_POOL_ID"] ?? "0"}`,
);
