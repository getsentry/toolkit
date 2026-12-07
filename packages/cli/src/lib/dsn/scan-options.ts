/**
 * DSN scanner preset for `walkFiles`.
 *
 * Expresses the policy the DSN scanner applies: a depth-3 cap, full
 * DSN skip list (including test/fixture dirs), monorepo-boundary
 * depth reset, and the `TEXT_EXTENSIONS` allowlist.
 *
 * Lives in `dsn/` rather than `scan/` so the core scanner module
 * stays policy-free.
 */

import type { WalkOptions } from "../scan/index.js";
import {
  DEFAULT_SKIP_DIRS,
  DSN_ADDITIONAL_SKIP_DIRS,
  isMonorepoPackageDir,
  TEXT_EXTENSIONS,
} from "../scan/index.js";

/**
 * DSN scanner depth limit. `maxDepth` caps directory descent; files
 * inside the last-entered directory are still yielded regardless. So
 * with `maxDepth: 3` + the monorepo descent hook, the deepest yielded
 * files look like `packages/foo/a/b/c/file.ts` — three directory
 * levels past the package boundary.
 */
export const DSN_MAX_DEPTH = 3;

/**
 * Build a `WalkOptions` recipe that produces DSN-scanner-equivalent
 * behavior. Callers provide `cwd`; this helper fills in the rest.
 */
export function dsnScanOptions(): Omit<WalkOptions, "cwd"> {
  return {
    extensions: TEXT_EXTENSIONS,
    alwaysSkipDirs: [...DEFAULT_SKIP_DIRS, ...DSN_ADDITIONAL_SKIP_DIRS],
    maxDepth: DSN_MAX_DEPTH,
    descentHook: dsnDescentHook,
    nestedGitignore: true,
    respectGitignore: true,
    hidden: true,
  };
}

/**
 * Test and fixture file names in the conventions of the scanned
 * languages: `foo.test.ts`, `foo.spec.js`, `foo_test.go`, `foo_spec.rb`,
 * `test_foo.py`, and `fixtures.ts`. Matched against the basename. Tests
 * that sit next to source, outside a skipped test dir, hold fixture
 * DSNs too.
 */
const TEST_FILE_PATTERN =
  /^(?:.+[._](?:test|spec)|fixtures?)\.[^.]+$|^test_.+\.py$/i;

/**
 * True when the DSN scanner should ignore the DSNs in this file,
 * because its name marks it as a test.
 *
 * @param relativePath - POSIX path of the file, relative to the scan root.
 */
export function isDsnTestFile(relativePath: string): boolean {
  const basename = relativePath.slice(relativePath.lastIndexOf("/") + 1);
  return TEST_FILE_PATTERN.test(basename);
}

/**
 * Entering a monorepo package dir resets the depth counter, giving
 * each package its own depth-3 budget. Exported for isolated tests.
 */
export function dsnDescentHook(relPath: string, currentDepth: number): number {
  return isMonorepoPackageDir(relPath) ? 0 : currentDepth + 1;
}
