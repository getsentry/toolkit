/**
 * The CLI on a runtime with no SQLite driver: Node.js < 22.15 without the
 * optional `@sentry/cli-sqlite-wasm` package, as when npm installed the CLI
 * on Node.js 22.15+ and a build tool runs it with an older Node.js.
 *
 * Commands that don't need the local database run with reads that miss and
 * cache writes dropped, with auth from `SENTRY_AUTH_TOKEN`. Commands that
 * must save what the user asked for (`auth login`,
 * `cli defaults <key> <value>`) fail with exit code 20 when they write.
 *
 * Each test runs the CLI from source in a subprocess, with
 * `test/fixtures/no-sqlite-driver.mjs` preloaded to hide the driver, so exit
 * codes and output are the real ones.
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { EXIT } from "../../src/lib/errors.js";

const CLI_DIR = join(import.meta.dirname, "../..");
const PRELOAD = pathToFileURL(
  join(CLI_DIR, "test/fixtures/no-sqlite-driver.mjs"),
).href;

const DRIVER_ERROR = "has no built-in SQLite (node:sqlite)";
const MISMATCH_HINT = "likely installed with a newer Node.js";

/**
 * Stands in for Sentry: lists one organization, whose region the CLI caches,
 * and refuses every other request, as for an unknown token.
 */
let server: Server;
let serverUrl: string;
let requests: string[];

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = req.url ?? "";
    requests.push(url);
    if (/^\/api\/0\/organizations\/(\?|$)/.test(url)) {
      const links = { regionUrl: serverUrl, organizationUrl: serverUrl };
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify([
          { id: "1", slug: "test-org", name: "Test Org", links },
        ]),
      );
      return;
    }
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ detail: "Invalid token" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

let dir: string;
let configDir: string;

beforeEach(async () => {
  requests = [];
  dir = await mkdtemp(join(tmpdir(), "no-sqlite-driver-"));
  configDir = join(dir, "config");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

type Result = { exitCode: number | null; stdout: string; stderr: string };

/** Run `sentry <args>` without a SQLite driver. */
function run(
  args: string[],
  env: Record<string, string> = {},
): Promise<Result> {
  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  for (const key of [
    "SENTRY_AUTH_TOKEN",
    "SENTRY_TOKEN",
    "SENTRY_ORG",
    "SENTRY_PROJECT",
  ]) {
    delete childEnv[key];
  }
  Object.assign(childEnv, {
    SENTRY_CONFIG_DIR: configDir,
    // Keep the user's ~/.sentryclirc and its token out of the run
    HOME: dir,
    USERPROFILE: dir,
    SENTRY_CLI_NO_TELEMETRY: "1",
    SENTRY_CLI_NO_UPDATE_CHECK: "1",
    NO_COLOR: "1",
    ...env,
  });
  const child = spawn(
    process.execPath,
    [
      "--experimental-strip-types",
      "--no-warnings",
      "--import",
      pathToFileURL(join(CLI_DIR, "script/require-shim.mjs")).href,
      "--import",
      PRELOAD,
      join(CLI_DIR, "src/bin.ts"),
      ...args,
    ],
    { cwd: dir, env: childEnv, stdio: ["ignore", "pipe", "pipe"] },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += String(chunk)));
  child.stderr.on("data", (chunk) => (stderr += String(chunk)));
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (exitCode) => resolve({ exitCode, stdout, stderr }));
  });
}

/**
 * An auth token from the environment, as CI and build tools pass it, for the
 * stand-in server.
 */
function envToken(): Record<string, string> {
  return {
    SENTRY_AUTH_TOKEN: "sntrys_test_token",
    SENTRY_URL: serverUrl,
    SENTRY_ORG: "test-org",
    SENTRY_PROJECT: "test-project",
  };
}

describe("without a SQLite driver", () => {
  test("--version prints the version and creates no database", async () => {
    const result = await run(["--version"]);

    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/^\d+\.\d+\.\d+/);
    expect(existsSync(configDir)).toBe(false);
  });

  test("--help prints help", async () => {
    const result = await run(["--help"]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("USAGE");
    expect(result.stderr).not.toContain(DRIVER_ERROR);
  });

  test("sourcemap upload with an env token reaches Sentry", async () => {
    await writeFile(join(dir, "app.js"), "console.log(1)\n");
    await writeFile(
      join(dir, "app.js.map"),
      JSON.stringify({ version: 3, sources: [], names: [], mappings: "" }),
    );

    const result = await run(["sourcemap", "upload", dir], envToken());

    expect(result.stderr).not.toContain(DRIVER_ERROR);
    expect(result.exitCode).not.toBe(EXIT.CONFIG);
    expect(requests.some((url) => url.includes("/chunk-upload/"))).toBe(true);
  });

  test("debug-files upload with an env token reaches Sentry", async () => {
    const result = await run(["debug-files", "upload", dir], envToken());

    expect(result.stderr).not.toContain(DRIVER_ERROR);
    expect(result.exitCode).not.toBe(EXIT.CONFIG);
    expect(requests.some((url) => url.includes("/chunk-upload/"))).toBe(true);
  });

  test("react-native xcode runs the build script it wraps", async () => {
    const marker = join(dir, "bundle-script-ran");
    const script = join(dir, "build.sh");
    await writeFile(script, `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 });

    const result = await run(
      ["react-native", "xcode", "--build-script", script],
      { ...envToken(), CONFIGURATION: "Debug" },
    );

    expect(result.stderr).not.toContain(DRIVER_ERROR);
    expect(result.exitCode).toBe(0);
    expect(existsSync(marker)).toBe(true);
  });

  test("org list with an env token runs, dropping its cache writes", async () => {
    const result = await run(["org", "list"], envToken());

    expect(result.stderr).not.toContain(DRIVER_ERROR);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("test-org");
    expect(existsSync(join(configDir, "cli.db"))).toBe(false);
  });

  test("auth login fails with the driver error and exit code 20", async () => {
    const result = await run(["auth", "login", "--token", "sntryu_test_token"]);

    expect(result.exitCode).toBe(EXIT.CONFIG);
    expect(result.stderr).toContain(
      "Can't save to the Sentry CLI's local database",
    );
    expect(result.stderr).toContain(MISMATCH_HINT);
    expect(requests).toEqual([]);
  });

  test("setting a default fails with exit code 20, showing them doesn't", async () => {
    const set = await run(["cli", "defaults", "org", "my-org"]);
    expect(set.exitCode).toBe(EXIT.CONFIG);
    expect(set.stderr).toContain(DRIVER_ERROR);

    const show = await run(["cli", "defaults"]);
    expect(show.exitCode).toBe(0);
  });

  test("a command that needs a login says why there is none", async () => {
    const result = await run(["issue", "list", "test-org/test-project"]);

    expect(result.exitCode).toBe(EXIT.CONFIG);
    expect(result.stderr).toContain("can't read a stored login");
    expect(result.stderr).toContain(DRIVER_ERROR);
    expect(result.stderr).toContain("SENTRY_AUTH_TOKEN");
    expect(requests).toEqual([]);
  });
});
