/**
 * SQLite adapter providing a unified API.
 *
 * This module is the single import point for all SQLite access in the
 * codebase. It provides a `.query(sql).get()` / `.all()` / `.run()`
 * interface and a manual `transaction()` wrapper.
 *
 * Two backing drivers are supported and selected at runtime:
 *
 * - **`node:sqlite`** (`DatabaseSync`) on Node.js 22.15+ — the built-in,
 *   native driver. This is the fast path used by the standalone binary
 *   (which always embeds a modern LTS Node.js) and by modern npm installs.
 * - **`node-sqlite3-wasm`** on Node.js 18–22.14 and Bun — a pure-WASM
 *   fallback for runtimes that lack `node:sqlite`. It comes from the
 *   `@sentry/cli-sqlite-wasm` package, an optional dependency whose `engines`
 *   range makes npm install it only on those Node.js versions. It is lazily
 *   `require()`d only in the fallback branch, and every bundle leaves it
 *   external.
 *
 * The two drivers have subtly different APIs; this adapter normalises them
 * behind a single surface. See {@link wrapStatement} for the parameter and
 * return-value differences that are reconciled here.
 */

import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { delimiter, join } from "node:path";
import { launchedThroughNpx } from "../app-identity.js";
import { getEnv } from "../env.js";
import { ConfigError } from "../errors.js";
import { logger } from "../logger.js";
import { isProcessRunning } from "../process-utils.js";

const _require = createRequire(import.meta.url);

const log = logger.withTag("sqlite");

/** Valid SQLite binding value. */
export type SQLQueryBindings =
  | string
  | number
  | bigint
  | boolean
  | null
  | Uint8Array
  | undefined;

/**
 * Which backing SQLite driver is active.
 *
 * - `"node"` — `node:sqlite` `DatabaseSync` (Node.js 22.15+).
 * - `"wasm"` — `node-sqlite3-wasm` (Node.js 18–22.14 fallback).
 */
type DriverKind = "node" | "wasm";

/**
 * Minimum Node.js version (major, minor) that ships a usable built-in
 * `node:sqlite` (`DatabaseSync`). Below this the WASM fallback is used.
 * The `engines` range of {@link WASM_DRIVER_PACKAGE} must be every version
 * below it (`test/lib/db/sqlite.test.ts` checks this).
 */
export const NODE_SQLITE_MIN_VERSION = [22, 15] as const;

/** The optional dependency that provides the WASM driver. */
export const WASM_DRIVER_PACKAGE = "@sentry/cli-sqlite-wasm";

/**
 * Prepared statement wrapper exposing `.get()`, `.all()`, `.run()`.
 *
 * Uses a Proxy to pass through any additional methods while normalising
 * `.get()` to return `null` (not `undefined`) for no-row results.
 */
type StatementWrapper = {
  get(...params: SQLQueryBindings[]): Record<string, SQLQueryBindings> | null;
  all(...params: SQLQueryBindings[]): Record<string, SQLQueryBindings>[];
  run(...params: SQLQueryBindings[]): void;
  [method: string]: unknown;
};

/**
 * Coerce a single bind value to a form both drivers accept.
 *
 * `node:sqlite` rejects JS booleans ("Provided value cannot be bound") while
 * `node-sqlite3-wasm` accepts them — normalise `boolean` → `0|1` for both so
 * the exported {@link SQLQueryBindings} `boolean` option behaves identically
 * regardless of runtime. `undefined` → `null` (the WASM driver rejects
 * `undefined`; `node:sqlite` callers never pass it).
 */
function normalizeBind(value: SQLQueryBindings): SQLQueryBindings {
  if (typeof value === "boolean") {
    return value ? 1 : 0;
  }
  if (value === undefined) {
    return null;
  }
  return value;
}

/**
 * Normalise positional bind parameters for the WASM driver.
 *
 * `node-sqlite3-wasm` expects a single array of bind values (`run([a, b])`),
 * whereas `node:sqlite` expects spread arguments (`run(a, b)`). Values are
 * also passed through {@link normalizeBind}.
 */
function toWasmParams(params: SQLQueryBindings[]): SQLQueryBindings[] {
  return params.map(normalizeBind);
}

/** Apply {@link normalizeBind} to spread params for the native driver. */
function toNodeParams(params: SQLQueryBindings[]): SQLQueryBindings[] {
  return params.map(normalizeBind);
}

/**
 * Wrap a driver-native prepared statement in the unified {@link StatementWrapper}.
 *
 * Reconciles the two drivers' calling conventions:
 * - **params**: `node:sqlite` takes spread args; `node-sqlite3-wasm` takes a
 *   single array. We branch on `kind` so callers can always use spread.
 * - **`.get()` no-row result**: both are normalised to `null`
 *   (`node:sqlite` returns `undefined`).
 *
 * @param stmt Driver-native statement (`node:sqlite` Statement or
 *   `node-sqlite3-wasm` Statement).
 * @param kind Which driver produced `stmt`.
 */
// oxlint-disable-next-line typescript/no-explicit-any -- backing driver types vary
function wrapStatement(stmt: any, kind: DriverKind): StatementWrapper {
  return new Proxy(stmt, {
    get(target, prop) {
      if (prop === "get") {
        return (...params: SQLQueryBindings[]) => {
          if (kind === "wasm") {
            const row = target.get(toWasmParams(params));
            // node-sqlite3-wasm leaves the statement's cursor open after a
            // single-row read, which keeps the SQLite lock held. That lock
            // (an on-disk `<db>.lock` mutex) then survives `Database.close()`
            // via close_v2's deferred-close, leaking a lock dir that blocks
            // the next process. Finalizing here releases the cursor so the
            // driver's own close-time unlock removes only *our* lock. (`.all()`
            // and `.run()` read to completion and auto-reset, so they don't
            // need this.) Guarded so a reused statement never double-finalizes.
            if (!target.isFinalized) {
              target.finalize();
            }
            return (
              (row as Record<string, SQLQueryBindings> | undefined) ?? null
            );
          }
          const row = target.get(...toNodeParams(params));
          // Normalise no-row result to null (node:sqlite returns undefined).
          return (row as Record<string, SQLQueryBindings> | undefined) ?? null;
        };
      }
      if (prop === "all") {
        return (...params: SQLQueryBindings[]) =>
          kind === "wasm"
            ? target.all(toWasmParams(params))
            : target.all(...toNodeParams(params));
      }
      if (prop === "run") {
        return (...params: SQLQueryBindings[]) =>
          kind === "wasm"
            ? target.run(toWasmParams(params))
            : target.run(...toNodeParams(params));
      }
      const value = Reflect.get(target, prop);
      if (typeof value === "function") {
        return value.bind(target);
      }
      return value;
    },
  }) as StatementWrapper;
}

/** Backing-driver constructor plus which kind it is. */
type ResolvedDriver = {
  // oxlint-disable-next-line typescript/no-explicit-any -- driver constructors differ
  Ctor: any;
  kind: DriverKind;
};

/**
 * Whether the current runtime, or the Node.js `version` given, provides a
 * usable built-in `node:sqlite`.
 *
 * Bun sets `process.versions.node` to a compat version but does not ship
 * `node:sqlite`; the try/catch in {@link resolveDriver} is the ultimate
 * guard, this is just the fast happy-path check.
 */
function hasNativeNodeSqlite(version = process.versions.node): boolean {
  const [major = 0, minor = 0] = version
    .replace(/^v/, "")
    .split(".")
    .map((n) => Number.parseInt(n, 10));
  const [minMajor, minMinor] = NODE_SQLITE_MIN_VERSION;
  if (major > minMajor) {
    return true;
  }
  return major === minMajor && minor >= minMinor;
}

let resolvedDriver: ResolvedDriver | null = null;

/**
 * Test-only override for which driver {@link resolveDriver} returns.
 * `null` means "use normal runtime detection".
 * @internal
 */
let forcedDriverKind: DriverKind | null = null;

/**
 * Force a specific backing driver for the next connection(s), or reset to
 * automatic detection with `null`. Clears the memoised resolution so the
 * change takes effect immediately.
 *
 * Intended for tests that need to exercise the WASM fallback on a modern
 * Node.js (where native `node:sqlite` would otherwise be chosen).
 *
 * @internal
 */
export function __setDriverForTests(kind: DriverKind | null): void {
  forcedDriverKind = kind;
  resolvedDriver = null;
  missingDriver = null;
}

/**
 * Where this Node.js likely came from, guessed from the environment, so the
 * error can say what to change. `ci.js` is required lazily: the error is rare
 * and this module is on the shell-completion fast path.
 */
function describeRuntimeSource(
  env: NodeJS.ProcessEnv,
  minVersion: string,
): string {
  const newer = findNodeWithSqliteOnPath(env);
  const hints: string[] = [];
  if (env["XCODE_VERSION_ACTUAL"]) {
    const nodeBinary = env["NODE_BINARY"] ? ` (${env["NODE_BINARY"]})` : "";
    const example = newer
      ? `${newer.path}, Node.js ${newer.version} on this PATH`
      : "the output of `command -v node` in your terminal";
    hints.push(
      `This is an Xcode build, which runs the Node.js in NODE_BINARY${nodeBinary}. ` +
        "React Native writes it to ios/.xcode.env.local on the first pod install and never updates it: " +
        `point it at Node.js ${minVersion}+, such as ${example}.`,
    );
  } else if (newer) {
    hints.push(
      `Node.js ${newer.version} at ${newer.path}, also on your PATH, has node:sqlite: run the CLI with that one.`,
    );
  }
  if (launchedThroughNpx()) {
    hints.push(
      "npx shares its cache (~/.npm/_npx) across Node.js versions, so a CLI it installed on a newer Node.js has no driver here. " +
        "Remove ~/.npm/_npx so npx installs it again for this Node.js.",
    );
  }
  const { isCi } = _require("../ci.js") as typeof import("../ci.js");
  if (isCi(env)) {
    hints.push(
      "In CI, install dependencies with the Node.js that runs the CLI, and don't restore node_modules cached from another Node.js version.",
    );
  }
  return hints.length > 0
    ? hints.join(" ")
    : "This happens with a global install or npx cache shared between Node.js versions, or a build tool that runs its own Node.js.";
}

/**
 * The first `node` on `env.PATH`, other than this one, whose version has
 * `node:sqlite`. Runs each candidate's `--version`, which is fine on this
 * error path only.
 */
function findNodeWithSqliteOnPath(
  env: NodeJS.ProcessEnv,
): { path: string; version: string } | undefined {
  const { execFileSync } = _require(
    "node:child_process",
  ) as typeof import("node:child_process");
  const name = process.platform === "win32" ? "node.exe" : "node";
  const seen = new Set([process.execPath]);
  for (const dir of (env["PATH"] ?? "").split(delimiter)) {
    const path = join(dir, name);
    if (!dir || seen.has(path) || !existsSync(path)) {
      continue;
    }
    seen.add(path);
    try {
      const version = execFileSync(path, ["--version"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 2000,
      }).trim();
      if (hasNativeNodeSqlite(version)) {
        return { path, version };
      }
    } catch (error) {
      log.debug(`Could not run ${path} --version`, error);
    }
  }
  return;
}

/**
 * The runtime has no `node:sqlite` and {@link WASM_DRIVER_PACKAGE} is not
 * installed, so the CLI has no SQLite driver. `getDatabase()` then returns a
 * store that reads nothing and throws this on writes to persistent tables, so
 * only commands that must save something fail.
 *
 * npm and pnpm skip the package when they install on Node.js 22.15+, because
 * of its `engines` range. The CLI then has no driver wherever an older
 * Node.js runs that install, such as an Xcode build phase whose
 * `NODE_BINARY` still points at an older version.
 */
export class MissingSqliteDriverError extends ConfigError {
  /**
   * @param problem What the CLI can't do without the database, such as
   *   save a login. Defaults to saving anything.
   */
  constructor(problem = "Can't save to the Sentry CLI's local database") {
    const runtime = process.versions["bun"]
      ? `Bun ${process.versions["bun"]}`
      : `Node.js ${process.version}`;
    const minVersion = NODE_SQLITE_MIN_VERSION.join(".");
    super(
      `${problem}: ${runtime} (${process.execPath}) has no built-in SQLite (node:sqlite), and ${WASM_DRIVER_PACKAGE} isn't installed.\n\n` +
        `npm and pnpm skip ${WASM_DRIVER_PACKAGE} when they install on Node.js ${minVersion}+, so the CLI was likely installed with a newer Node.js than the one running it now. ` +
        describeRuntimeSource(getEnv(), minVersion),
      `Run the CLI with Node.js ${minVersion} or later, reinstall dependencies with this Node.js, or install the standalone binary (curl -fsSL https://cli.sentry.dev/install | bash). ` +
        "Commands that only need an auth token work without the local database: set SENTRY_AUTH_TOKEN.",
    );
    this.name = "MissingSqliteDriverError";
  }
}

/**
 * Load the WASM driver from {@link WASM_DRIVER_PACKAGE}.
 *
 * @throws {MissingSqliteDriverError} When the package is not installed.
 */
// oxlint-disable-next-line typescript/no-explicit-any -- driver types loaded lazily
function loadWasmDriver(): any {
  try {
    // A literal specifier, not WASM_DRIVER_PACKAGE, so bundlers see it.
    return (_require("@sentry/cli-sqlite-wasm") as { Database: unknown })
      .Database;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "MODULE_NOT_FOUND") {
      throw error;
    }
    log.debug(`Could not load ${WASM_DRIVER_PACKAGE}`, error);
    throw new MissingSqliteDriverError();
  }
}

/** The miss from {@link loadWasmDriver}, so the package is looked up once. */
let missingDriver: MissingSqliteDriverError | null = null;

/**
 * Resolve the SQLite database constructor for the current runtime.
 *
 * Prefers native `node:sqlite` (`DatabaseSync`); falls back to the WASM
 * driver on older Node.js and Bun. Memoised after first resolution.
 *
 * The WASM driver is `require()`d only inside the fallback branch, and every
 * bundle marks {@link WASM_DRIVER_PACKAGE} external. The standalone binary
 * always runs Node.js ≥ 22.15, so the branch is dead code there.
 *
 * @throws {MissingSqliteDriverError} When the runtime needs the WASM driver
 *   and it is not installed.
 */
export function resolveDriver(): ResolvedDriver {
  if (resolvedDriver) {
    return resolvedDriver;
  }
  if (missingDriver) {
    throw missingDriver;
  }

  if (
    forcedDriverKind === "node" ||
    (!forcedDriverKind && hasNativeNodeSqlite())
  ) {
    try {
      resolvedDriver = {
        Ctor: _require("node:sqlite").DatabaseSync,
        kind: "node",
      };
      return resolvedDriver;
    } catch (error) {
      // When the native driver was *explicitly* requested (tests), silently
      // swapping to WASM would run against the wrong backend and mask failures.
      // Only auto-fall-through when the choice was ours (version-based).
      if (forcedDriverKind === "node") {
        throw error;
      }
      // node:sqlite genuinely unavailable despite the version check
      // (e.g. Bun, or a Node build without SQLite). Fall through to WASM.
      log.debug("node:sqlite unavailable, falling back to WASM driver", error);
    }
  }

  try {
    resolvedDriver = { Ctor: loadWasmDriver(), kind: "wasm" };
  } catch (error) {
    if (error instanceof MissingSqliteDriverError) {
      missingDriver = error;
    }
    throw error;
  }
  return resolvedDriver;
}

/** Whether this runtime has no SQLite driver (see {@link MissingSqliteDriverError}). */
export function isSqliteDriverMissing(): boolean {
  try {
    resolveDriver();
    return false;
  } catch (error) {
    if (error instanceof MissingSqliteDriverError) {
      return true;
    }
    throw error;
  }
}

/**
 * Fallback age (ms) beyond which a `<db>.lock` directory with no usable PID
 * sentinel is treated as stale.
 *
 * The WASM driver acquires the lock (`mkdir`) for the duration of a write and
 * releases it (`rmdir`) when SQLite drops to lock level NONE; while held, the
 * directory's mtime is frozen at acquisition time (the driver never re-touches
 * it). A held lock therefore ages, so a pure time threshold cannot by itself
 * distinguish "long-running live writer" from "orphaned by a dead process" —
 * that is what the PID sentinel is for. This age check is only the fallback
 * for locks with no readable sentinel (e.g. left by an older CLI version); it
 * is kept generously large so it never races a plausibly-live writer.
 */
const STALE_LOCK_MAX_AGE_MS = 60_000;

/**
 * Minimum age (ms) before a lock may be removed *at all*, even when the PID
 * sentinel says its owner is dead.
 *
 * The sentinel is a single shared file, so it can be stale: a leftover
 * `.lock.owner` naming a dead PID may sit next to a lock that a *different*,
 * still-live process (e.g. an older CLI that doesn't write sentinels) just
 * acquired. Refusing to delete any lock younger than this floor guarantees we
 * never steal a freshly-acquired live lock on the strength of a stale
 * sentinel. It is comfortably larger than a single write's lock hold (sub-ms
 * to a few ms) but small enough that Ctrl+C recovery is near-instant instead
 * of the old 60s wait.
 */
const LOCK_SAFETY_FLOOR_MS = 3000;

/**
 * Sibling file recording the PID of the process that most recently opened the
 * DB on the WASM path. Lets a later invocation test whether a leftover
 * `<db>.lock` belongs to a still-running process or an orphan. Kept *outside*
 * the lock directory itself: a file inside it would make the driver's
 * `rmdir`-based unlock fail, defeating the driver's own cleanup.
 */
function lockOwnerPath(dbPath: string): string {
  return `${dbPath}.lock.owner`;
}

/**
 * Remove a stale lock directory left by a previous `node-sqlite3-wasm`
 * process.
 *
 * The WASM driver implements SQLite file locking by `mkdir("<db>.lock")`
 * (an atomic mutex) and releasing it with `rmdir` only when SQLite lowers
 * the lock to NONE. If a process is killed (SIGINT/SIGKILL) while holding a
 * lock — bypassing our normal close — the empty directory is left behind, and
 * the next invocation's `mkdir` fails with EEXIST, surfacing as "database is
 * locked".
 *
 * Removal is deliberately conservative — it never deletes a lock that could
 * still be live:
 *  - A lock younger than {@link LOCK_SAFETY_FLOOR_MS} is always kept, even if a
 *    (possibly stale) sentinel names a dead PID. This stops a leftover sentinel
 *    from stealing a lock another process just acquired.
 *  - Past that floor, a dead-owner sentinel means the lock is provably orphaned
 *    → clear it immediately (near-instant Ctrl+C recovery).
 *  - A live-owner sentinel means a genuine live lock → keep it (contention is
 *    left to SQLite's `busy_timeout`).
 *  - With no readable sentinel we fall back to the {@link STALE_LOCK_MAX_AGE_MS}
 *    age heuristic.
 *
 * Only the empty lock directory is removed (`rmdir` leaves a non-empty dir
 * intact). Best-effort: any failure is swallowed so a permissions issue or a
 * genuine race degrades to the driver's own locking error rather than a crash.
 */
function clearStaleWasmLock(dbPath: string): void {
  if (dbPath === ":memory:" || dbPath === "") {
    return;
  }
  const lockDir = `${dbPath}.lock`;
  try {
    const stat = statSync(lockDir); // throws ENOENT when no lock — common case
    const age = Date.now() - stat.mtimeMs;

    // Safety floor: too fresh to touch. A lock this young may have just been
    // acquired by a live peer, and a stale sentinel must not override that.
    if (age < LOCK_SAFETY_FLOOR_MS) {
      return;
    }

    const owner = readLockOwner(dbPath);
    if (owner !== null) {
      if (isProcessRunning(owner)) {
        // Owner still running: a genuine live lock. Leave it to busy_timeout.
        return;
      }
      // Owner dead and lock past the safety floor: provably orphaned.
    } else if (age < STALE_LOCK_MAX_AGE_MS) {
      // No sentinel to prove death; not old enough for the age fallback.
      return;
    }

    // rmdirSync only removes empty directories, so this can never delete a
    // lock actively held with contents (this driver's locks are always empty).
    rmdirSync(lockDir);
    log.debug(`Cleared orphaned WASM SQLite lock: ${lockDir}`);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // ENOENT: no stale lock (the common case). Anything else is logged.
    if (code !== "ENOENT") {
      log.debug("Could not clear stale WASM SQLite lock", error);
    }
  }
}

/**
 * Record the current process as the WASM lock owner (best-effort).
 * Written on open so a later invocation can test our liveness if we're killed
 * mid-write before {@link removeLockOwner} runs.
 */
function writeLockOwner(dbPath: string): void {
  if (dbPath === ":memory:" || dbPath === "") {
    return;
  }
  try {
    writeFileSync(lockOwnerPath(dbPath), String(process.pid));
  } catch (error) {
    log.debug("Could not write WASM lock owner sentinel", error);
  }
}

/** Read the recorded owner PID, or null if absent/unreadable. */
function readLockOwner(dbPath: string): number | null {
  // oxlint-disable-next-line sentry-cli/no-silent-catch -- grandfathered silent catch — see #1531; drain by adding log.debug()/log.warn() or re-throwing.
  try {
    const pid = Number.parseInt(
      readFileSync(lockOwnerPath(dbPath), "utf8"),
      10,
    );
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/** Remove our owner sentinel on clean close (best-effort). */
function removeLockOwner(dbPath: string): void {
  if (dbPath === ":memory:" || dbPath === "") {
    return;
  }
  try {
    rmSync(lockOwnerPath(dbPath), { force: true });
  } catch (error) {
    log.debug("Could not remove WASM lock owner sentinel", error);
  }
}

/** Offset of the write-version byte in the SQLite file header. */
const HEADER_WRITE_VERSION_OFFSET = 18;

/** Header file-format version that marks a WAL-mode database. */
const WAL_FORMAT_VERSION = 2;

/**
 * Whether the database file at `dbPath` is in WAL mode.
 *
 * WAL mode is stored in the file header, so a database that the native
 * driver put in WAL mode stays in it after that process exits.
 */
function isWalModeFile(dbPath: string): boolean {
  if (dbPath === ":memory:" || dbPath === "") {
    return false;
  }
  let fd: number | undefined;
  try {
    fd = openSync(dbPath, "r");
    const header = Buffer.alloc(HEADER_WRITE_VERSION_OFFSET + 1);
    const bytesRead = readSync(fd, header, 0, header.length, 0);
    return (
      bytesRead === header.length &&
      header[HEADER_WRITE_VERSION_OFFSET] === WAL_FORMAT_VERSION
    );
  } catch (error) {
    // ENOENT: a new database (the common first-run case).
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      log.debug("Could not read the SQLite file header", error);
    }
    return false;
  } finally {
    if (fd !== undefined) {
      closeSync(fd);
    }
  }
}

/**
 * Switch a WAL-mode database back to a rollback journal so the WASM driver
 * can use it.
 *
 * The native driver (Node.js 22.15+ and the standalone binary) puts `cli.db`
 * in WAL mode. The WASM driver has no shared memory, so SQLite can't open a
 * WAL database through it: every statement that reads the file fails with
 * "unable to open database file". In exclusive locking mode SQLite reads WAL
 * without shared memory, so the switch runs in that mode. The native driver
 * turns WAL back on the next time it opens the file.
 *
 * Skipped while a `-shm` file exists: a native process may have the database
 * open, and changing the journal mode under it isn't safe. Opening then fails
 * as it did before.
 */
// oxlint-disable-next-line typescript/no-explicit-any -- WASM driver types are loaded lazily
function leaveWalMode(db: any, dbPath: string): void {
  if (!isWalModeFile(dbPath)) {
    return;
  }
  if (existsSync(`${dbPath}-shm`)) {
    log.debug(
      `Leaving ${dbPath} in WAL mode: another process may have it open`,
    );
    return;
  }
  db.exec("PRAGMA locking_mode = EXCLUSIVE");
  db.exec("PRAGMA journal_mode = DELETE");
  db.exec("PRAGMA locking_mode = NORMAL");
  log.debug(`Switched ${dbPath} from WAL to a rollback journal`);
}

/**
 * SQLite database wrapper.
 *
 * - `exec(sql)` — execute raw SQL (DDL, multi-statement)
 * - `query(sql)` — prepare a statement → `.get()` / `.all()` / `.run()`
 * - `close()` — close the connection
 * - `transaction(fn)` — wrap a function in BEGIN/COMMIT/ROLLBACK
 */
export class Database {
  // oxlint-disable-next-line typescript/no-explicit-any -- backing driver resolved at runtime
  private readonly db: any;

  /** Which backing driver this instance uses (for param normalisation). */
  private readonly kind: DriverKind;

  /** On-disk path (for WASM lock-owner sentinel cleanup on close). */
  private readonly path: string;

  constructor(path: string) {
    const { Ctor, kind } = resolveDriver();
    if (kind === "wasm") {
      clearStaleWasmLock(path);
    }
    this.db = new Ctor(path);
    this.kind = kind;
    this.path = path;
    if (kind === "wasm") {
      // Record ourselves so a later invocation can tell whether a leftover
      // lock (e.g. after we're SIGINT-killed mid-write) is orphaned or live.
      writeLockOwner(path);
      try {
        leaveWalMode(this.db, path);
      } catch (error) {
        this.close();
        throw error;
      }
    }
  }

  /**
   * Which backing SQLite driver is active (`"node"` or `"wasm"`).
   *
   * Callers use this to skip pragmas the WASM driver doesn't support (e.g.
   * `journal_mode = WAL`, which it silently ignores).
   */
  get driverKind(): DriverKind {
    return this.kind;
  }

  /** Execute raw SQL (DDL statements, multi-statement strings). */
  exec(sql: string): void {
    this.db.exec(sql);
  }

  /**
   * Prepare a SQL statement.
   * Returns a wrapper with `.get()`, `.all()`, `.run()`.
   */
  query(sql: string): StatementWrapper {
    return wrapStatement(this.db.prepare(sql), this.kind);
  }

  /**
   * Close the database connection.
   *
   * On the WASM path the driver releases its own `<db>.lock` mutex during
   * close, provided no statement cursor is still open — which the `.get()`
   * wrapper guarantees by finalizing after each single-row read. We do NOT
   * remove the lock directory ourselves here: `<db>.lock` is a path-keyed
   * cross-process mutex, so a stray `rmdir` could delete a concurrently-
   * running CLI's live lock and allow two writers at once (corruption). Stale
   * locks left by a crashed process are handled at open time by
   * {@link clearStaleWasmLock}. We do clear our own owner sentinel so it can't
   * linger and be misread by a later invocation.
   */
  close(): void {
    this.db.close();
    if (this.kind === "wasm") {
      removeLockOwner(this.path);
    }
  }

  /**
   * Wrap a function in a transaction. Returns a callable that executes
   * the function within BEGIN/COMMIT, with ROLLBACK on error.
   *
   * Neither `node:sqlite` nor `node-sqlite3-wasm` exposes a native
   * `transaction()` helper, so this always uses the manual wrapper.
   *
   * `BEGIN IMMEDIATE` takes the write lock up front. A deferred `BEGIN`
   * that reads and then writes fails at once with "database is locked"
   * when another CLI process wrote in between: in WAL mode SQLite can't
   * upgrade that read to a write, so `busy_timeout` never waits.
   */
  transaction<T>(fn: () => T): () => T {
    if (typeof this.db.transaction === "function") {
      return this.db.transaction(fn);
    }
    return () => {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        const result = fn();
        this.db.exec("COMMIT");
        return result;
      } catch (error) {
        try {
          this.db.exec("ROLLBACK");
        } catch (rollbackError) {
          log.debug("ROLLBACK failed after transaction error", rollbackError);
        }
        throw error;
      }
    };
  }
}

/**
 * The part of {@link Database} that `getDatabase()` callers use. The stores in
 * `read-only.ts` implement it without a connection.
 */
export type DatabaseHandle = Pick<
  Database,
  "exec" | "query" | "transaction" | "close"
>;
