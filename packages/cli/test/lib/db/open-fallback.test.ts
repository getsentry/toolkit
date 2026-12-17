/**
 * Tests for the in-memory fallback in `getDatabase()`.
 *
 * The database only holds caches and settings, so a `cli.db` that can't be
 * opened must not fail the command. `getDatabase()` warns and uses an
 * in-memory database instead; `getRawDatabase()` keeps throwing so repair and
 * backup code never act on the in-memory copy. With no SQLite driver at all,
 * `getDatabase()` returns a store that only fails writes to persistent tables.
 */

import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import Module, { createRequire } from "node:module";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  closeDatabase,
  getDatabase,
  getRawDatabase,
} from "../../../src/lib/db/index.js";
import {
  resetReadonlyWarning,
  silenceReadonlyHandling,
} from "../../../src/lib/db/resilient.js";
import {
  __setDriverForTests,
  MissingSqliteDriverError,
  WASM_DRIVER_PACKAGE,
} from "../../../src/lib/db/sqlite.js";
import { getMetadata, setMetadata } from "../../../src/lib/db/utils.js";
import { NO_PERSISTENCE_ENV_VAR, withEnv } from "../../../src/lib/env.js";
import { EXIT } from "../../../src/lib/errors.js";
import { useTestConfigDir } from "../../helpers.js";

const getConfigDir = useTestConfigDir("db-open-fallback-");

const NOT_A_DATABASE = "this is not a SQLite database file".repeat(10);

afterEach(() => {
  __setDriverForTests(null);
  resetReadonlyWarning();
  vi.restoreAllMocks();
});

/** Capture everything written to stderr, where the logger prints warnings. */
function captureStderr(): () => string {
  const spy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  return () => spy.mock.calls.map((call) => String(call[0])).join("");
}

type ResolveFilename = (
  this: unknown,
  request: string,
  ...rest: unknown[]
) => string;

/**
 * Make `require()` fail to find the WASM SQLite package, as in an install
 * that npm made on Node.js 22.15+, until the returned function runs.
 */
function hideWasmDriverPackage(): () => void {
  const loader = Module as unknown as { _resolveFilename: ResolveFilename };
  const resolveFilename = loader._resolveFilename;
  const require = createRequire(import.meta.url);
  // A loaded copy would be returned without resolving the package again.
  delete require.cache[require.resolve(WASM_DRIVER_PACKAGE)];
  loader._resolveFilename = function (request, ...rest) {
    if (request === WASM_DRIVER_PACKAGE) {
      throw Object.assign(new Error(`Cannot find module '${request}'`), {
        code: "MODULE_NOT_FOUND",
      });
    }
    return resolveFilename.call(this, request, ...rest);
  };
  return () => {
    loader._resolveFilename = resolveFilename;
  };
}

/** Write a metadata key and read it back through `getDatabase()`. */
function writeAndReadMetadata(): string | undefined {
  const db = getDatabase();
  setMetadata(db, { "fallback-test": "ok" });
  return getMetadata(db, ["fallback-test"]).get("fallback-test");
}

describe("getDatabase when cli.db can't be opened", () => {
  test("warns and uses an in-memory database", () => {
    const dbPath = join(getConfigDir(), "cli.db");
    writeFileSync(dbPath, NOT_A_DATABASE);
    const stderr = captureStderr();

    expect(writeAndReadMetadata()).toBe("ok");

    expect(stderr()).toContain("Could not open the local database");
    expect(readFileSync(dbPath, "utf8")).toBe(NOT_A_DATABASE);
  });

  test("stays off stderr when database warnings are silenced", () => {
    writeFileSync(join(getConfigDir(), "cli.db"), NOT_A_DATABASE);
    silenceReadonlyHandling();
    const stderr = captureStderr();

    expect(writeAndReadMetadata()).toBe("ok");

    expect(stderr()).not.toContain("Could not open the local database");
  });

  test("getRawDatabase throws instead of returning the in-memory database", () => {
    writeFileSync(join(getConfigDir(), "cli.db"), NOT_A_DATABASE);
    captureStderr();

    getDatabase();

    expect(() => getRawDatabase()).toThrow();
  });

  test("tries cli.db again after the database is closed", () => {
    const dbPath = join(getConfigDir(), "cli.db");
    writeFileSync(dbPath, NOT_A_DATABASE);
    captureStderr();
    getDatabase();
    closeDatabase();

    rmSync(dbPath);
    expect(writeAndReadMetadata()).toBe("ok");
    expect(getRawDatabase()).toBeDefined();
  });

  test("a read-only call that can't open cli.db leaves later calls on the file", () => {
    const dbPath = join(getConfigDir(), "cli.db");
    writeFileSync(dbPath, NOT_A_DATABASE);
    const stderr = captureStderr();

    withEnv({ ...process.env, [NO_PERSISTENCE_ENV_VAR]: "1" }, () =>
      getDatabase(),
    );
    expect(stderr()).not.toContain("Could not open the local database");

    rmSync(dbPath);
    expect(writeAndReadMetadata()).toBe("ok");
    expect(getRawDatabase()).toBeDefined();
  });

  test("a WAL-mode cli.db read by the WASM driver still works", () => {
    __setDriverForTests("node");
    getDatabase();
    closeDatabase();
    // A native process that still has the database open keeps a -shm file,
    // so the WASM driver can't switch the file out of WAL mode.
    writeFileSync(join(getConfigDir(), "cli.db-shm"), "");
    captureStderr();

    __setDriverForTests("wasm");
    expect(writeAndReadMetadata()).toBe("ok");
  });
});

describe("getDatabase without the WASM SQLite package", () => {
  /** Run `fn` with no SQLite driver, as on Node.js < 22.15 without the package. */
  function withoutDriver<T>(fn: () => T): T {
    __setDriverForTests("wasm");
    const restore = hideWasmDriverPackage();
    try {
      return fn();
    } finally {
      restore();
    }
  }

  test("reads miss and cache writes are dropped, silently", () => {
    const stderr = captureStderr();

    withoutDriver(() => {
      const db = getDatabase();
      expect(getMetadata(db, ["x"]).size).toBe(0);
      db.query("INSERT INTO project_cache (cache_key) VALUES (?)").run("k");
      db.query("DELETE FROM project_aliases").run();
      // `account_id` is a column, not the persistent `accounts` table.
      db.query(
        "INSERT OR REPLACE INTO org_regions (org_slug, account_id) VALUES (?, ?)",
      ).run("org", 1);
    });

    expect(stderr()).toBe("");
    expect(existsSync(join(getConfigDir(), "cli.db"))).toBe(false);
  });

  test("writes to persistent tables throw MissingSqliteDriverError", () => {
    const error = withoutDriver(() => {
      try {
        setMetadata(getDatabase(), { "fallback-test": "ok" });
      } catch (thrown) {
        return thrown;
      }
      return;
    });

    expect(error).toBeInstanceOf(MissingSqliteDriverError);
    const driverError = error as MissingSqliteDriverError;
    expect(driverError.exitCode).toBe(EXIT.CONFIG);
    expect(driverError.message).toContain(
      `${WASM_DRIVER_PACKAGE} isn't installed`,
    );
    expect(driverError.message).toContain(
      "likely installed with a newer Node.js than the one running it now",
    );
    expect(driverError.format()).toContain("Node.js 22.15 or later");
    expect(driverError.format()).toContain("SENTRY_AUTH_TOKEN");
  });

  test("an UPDATE of a persistent table throws", () => {
    withoutDriver(() => {
      const statement = getDatabase().query(
        "UPDATE accounts SET is_active = 0 WHERE is_active = 1",
      );
      expect(() => statement.run()).toThrow(MissingSqliteDriverError);
    });
  });

  describe("the error says where this Node.js likely came from", () => {
    /** The error message under `env`, with nothing else hinting at a source. */
    function messageIn(env: NodeJS.ProcessEnv): string {
      return withEnv(env, () => new MissingSqliteDriverError().message);
    }

    test("an Xcode build names NODE_BINARY and .xcode.env.local", () => {
      const message = messageIn({
        XCODE_VERSION_ACTUAL: "1600",
        NODE_BINARY: "/opt/node20/bin/node",
      });
      expect(message).toContain(
        "runs the Node.js in NODE_BINARY (/opt/node20/bin/node)",
      );
      expect(message).toContain("ios/.xcode.env.local");
    });

    test("npx points at its shared cache", () => {
      expect(messageIn({ npm_command: "exec" })).toContain("~/.npm/_npx");
    });

    test("CI points at the install step's Node.js", () => {
      expect(messageIn({ GITHUB_ACTIONS: "true" })).toContain("In CI");
    });

    /** A PATH with a fake `node` that reports `version`. */
    function pathWithNode(version: string): string {
      const dir = mkdtempSync(join(getConfigDir(), "bin-"));
      writeFileSync(join(dir, "node"), `#!/bin/sh\necho ${version}\n`, {
        mode: 0o755,
      });
      return dir;
    }

    test.skipIf(process.platform === "win32")(
      "names a Node.js on PATH that has node:sqlite",
      () => {
        const dir = pathWithNode("v24.15.0");
        expect(messageIn({ PATH: dir })).toContain(
          `Node.js v24.15.0 at ${join(dir, "node")}, also on your PATH`,
        );
        expect(
          messageIn({ PATH: dir, XCODE_VERSION_ACTUAL: "1600" }),
        ).toContain(`such as ${join(dir, "node")}, Node.js v24.15.0`);
      },
    );

    test.skipIf(process.platform === "win32")(
      "skips a Node.js on PATH that is too old",
      () => {
        expect(messageIn({ PATH: pathWithNode("v22.14.0") })).not.toContain(
          "also on your PATH",
        );
      },
    );

    test("with no hints, it names the common causes", () => {
      expect(messageIn({})).toContain("a build tool that runs its own Node.js");
    });
  });

  test("getRawDatabase throws MissingSqliteDriverError", () => {
    withoutDriver(() => {
      expect(() => getRawDatabase()).toThrow(MissingSqliteDriverError);
    });
  });

  test("opens cli.db once the package is there", () => {
    __setDriverForTests("wasm");
    hideWasmDriverPackage()();

    expect(writeAndReadMetadata()).toBe("ok");
  });
});
