/**
 * Bundle Smoke Tests
 *
 * Verifies the npm bundle is correctly built and can be executed by Node.js.
 * These tests ensure the bundle has proper shebang and runs without syntax errors.
 */

import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { build } from "esbuild";
import { beforeAll, describe, expect, test } from "vitest";
import pkg from "../../package.json" with { type: "json" };
import { hasWizardRunner, INTEGRATION_IDS } from "../../src/lib/wizard/run.js";
import { BUNDLE_BIN_PATH, ensureBundleBuilt } from "./bundle-setup.js";

function noop(): void {
  // Intentionally empty — absorbs async spawn errors
}

/** Spawn a process, collect stdout/stderr as strings, and return exit code. */
async function spawnCollect(
  cmd: string,
  args: string[],
  opts?: { cwd?: string; env?: NodeJS.ProcessEnv; closeStdin?: boolean },
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const proc = spawn(cmd, args, {
    cwd: opts?.cwd,
    env: opts?.env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  proc.on("error", noop);
  if (opts?.closeStdin) {
    proc.stdin.end();
  }

  let stdout = "";
  let stderr = "";
  proc.stdout.on("data", (d: Buffer) => {
    stdout += d;
  });
  proc.stderr.on("data", (d: Buffer) => {
    stderr += d;
  });

  const exitCode = await new Promise<number>((resolve) =>
    proc.on("close", (code) => resolve(code ?? 1)),
  );
  return { stdout, stderr, exitCode };
}

const ROOT_DIR = join(import.meta.dirname, "../..");
const JS_FILE_RE = /\.[cm]?js$/;

describe("npm bundle", () => {
  beforeAll(async () => {
    await ensureBundleBuilt();
  }, 120_000); // Cold CI builds include the MCP runtime dependencies

  test("bundle file exists", () => {
    expect(existsSync(BUNDLE_BIN_PATH)).toBe(true);
  });

  test("bundle starts with node shebang", async () => {
    const content = await readFile(BUNDLE_BIN_PATH, "utf-8");

    // The bundle MUST start with the Node.js shebang for npm global installs to work
    // Without this, Unix shells try to execute the JavaScript as shell commands
    expect(content.startsWith("#!/usr/bin/env node")).toBe(true);
  });

  test("bundle executes without syntax errors", async () => {
    // Run the bundle with --version to verify it executes correctly
    // Using --version instead of --help as it has fewer dependencies
    // This catches the exact error from the bug report where the shell
    // tried to interpret JavaScript as shell commands
    const { stdout, stderr } = await spawnCollect(
      "node",
      [BUNDLE_BIN_PATH, "--version"],
      {
        cwd: ROOT_DIR,
      },
    );

    // Should not have shell syntax errors (the original bug)
    expect(stderr).not.toContain("syntax error");
    expect(stderr).not.toContain("unexpected token");

    // The CLI should start and produce some output
    // Even if it exits non-zero due to missing config, it should run as JS not shell
    const output = stdout + stderr;
    expect(output.length).toBeGreaterThan(0);
  }, 15_000); // Allow up to 15s for cold Node.js JIT startup on slow CI runners

  test("bundle does not emit Node.js warnings", async () => {
    // Run the bundle and capture stderr to check for warnings
    // This ensures we don't regress on warning suppression (e.g., SQLite experimental)
    const { stderr } = await spawnCollect(
      "node",
      [BUNDLE_BIN_PATH, "--version"],
      {
        cwd: ROOT_DIR,
      },
    );

    // Should not have any Node.js warnings
    expect(stderr).not.toContain("ExperimentalWarning");
    expect(stderr).not.toContain("DeprecationWarning");
    expect(stderr).not.toContain("Warning:");
  }, 15_000); // Allow up to 15s for cold Node.js JIT startup on slow CI runners

  test("bundle can be executed directly on Unix", async () => {
    // Skip on Windows where shebang doesn't apply
    if (process.platform === "win32") {
      return;
    }

    // Make the bundle executable
    const { chmod } = await import("node:fs/promises");
    await chmod(BUNDLE_BIN_PATH, 0o755);

    // Execute it directly (like npm global install would)
    const { stdout, stderr } = await spawnCollect(
      BUNDLE_BIN_PATH,
      ["--version"],
      {
        cwd: ROOT_DIR,
      },
    );

    // This is the exact error from the bug report - shell interpreting JS as bash
    expect(stderr).not.toContain("syntax error near unexpected token");

    // The CLI should start and produce some output
    const output = stdout + stderr;
    expect(output.length).toBeGreaterThan(0);
  }, 15_000); // Allow up to 15s for cold Node.js JIT startup on slow CI runners

  test("npm package leaves the WASM SQLite driver to its optional dependency", async () => {
    const { stdout, exitCode } = await spawnCollect(
      "npm",
      ["pack", "--dry-run", "--json", "--ignore-scripts"],
      { cwd: ROOT_DIR },
    );
    expect(exitCode).toBe(0);
    const [pack] = JSON.parse(stdout) as [{ files: { path: string }[] }];
    const paths = pack.files.map((file) => file.path);
    expect(paths).toContain("dist/bin.cjs");
    expect(paths.filter((path) => path.includes("sqlite3-wasm"))).toEqual([]);

    // The driver's Emscripten glue calls sqlite3_open_v2 through cwrap.
    const scripts = paths.filter((path) => JS_FILE_RE.test(path));
    const sources = await Promise.all(
      scripts.map((path) => readFile(join(ROOT_DIR, path), "utf-8")),
    );
    const withGlue = scripts.filter((_, index) =>
      sources[index]?.includes("open_v2"),
    );
    expect(withGlue).toEqual([]);
  }, 60_000);

  test("bundle exercises SQLite and auth DB (auth status)", async () => {
    // Run `auth status` without a token — exercises SQLite initialization,
    // schema migrations, auth DB reads, and telemetry lazy import.
    // This catches lazy-import and require-resolution bugs that --version misses.
    const { stdout, stderr, exitCode } = await spawnCollect(
      "node",
      [BUNDLE_BIN_PATH, "auth", "status"],
      {
        cwd: ROOT_DIR,
        env: {
          ...process.env,
          // Do NOT set SENTRY_CLI_NO_TELEMETRY — we want to exercise telemetry init
          SENTRY_AUTH_TOKEN: "",
          SENTRY_TOKEN: "",
        },
      },
    );

    const output = stdout + stderr;

    // Must exit 10 (AUTH_NOT_AUTHENTICATED), not crash
    expect(exitCode).toBe(10);
    expect(output.toLowerCase()).toContain("not authenticated");

    // Must not contain Node.js module resolution errors
    expect(output).not.toContain("Cannot find module");
    expect(output).not.toContain("MODULE_NOT_FOUND");
    expect(output).not.toContain("ERR_MODULE_NOT_FOUND");
  }, 15_000);

  test("bundle exercises SQLite with cli defaults", async () => {
    // `cli defaults` (no args) reads all defaults from SQLite — exercises
    // DB init and the metadata KV store without requiring auth.
    const { stdout, stderr, exitCode } = await spawnCollect(
      "node",
      [BUNDLE_BIN_PATH, "cli", "defaults"],
      {
        cwd: ROOT_DIR,
        env: {
          ...process.env,
          SENTRY_AUTH_TOKEN: "",
          SENTRY_TOKEN: "",
        },
      },
    );

    const output = stdout + stderr;

    // Should succeed — cli defaults with no args just shows current state
    expect(exitCode).toBe(0);

    // Must not contain module resolution errors
    expect(output).not.toContain("Cannot find module");
    expect(output).not.toContain("MODULE_NOT_FOUND");
  }, 15_000);

  test("__complete runs from dist/complete.cjs without loading the CLI", async () => {
    // Print the JavaScript files the run read, so the test sees what a TAB
    // press pays for. `dist/bin.cjs` reads its chunks with readFileSync.
    const { stdout, stderr, exitCode } = await spawnCollect(
      "node",
      [
        "-e",
        `const fs = require("node:fs");
        const readFileSync = fs.readFileSync;
        const read = [];
        fs.readFileSync = function (path, ...rest) {
          if (typeof path === "string" && /\\.[cm]?js$/.test(path)) read.push(path);
          return readFileSync.call(this, path, ...rest);
        };
        process.on("exit", () => process.stderr.write(JSON.stringify(read)));
        process.argv.splice(1, 0, ${JSON.stringify(BUNDLE_BIN_PATH)});
        require(process.argv[1]);`,
        "__complete",
        "issue",
        "list",
        "--period",
        "",
      ],
      { cwd: ROOT_DIR },
    );

    expect(exitCode).toBe(0);
    expect(stdout).toContain("24h\tLast 24 hours");
    const loaded = (JSON.parse(stderr) as string[]).map((path) =>
      basename(path),
    );
    expect(loaded).toContain("complete.cjs");
    expect(loaded).not.toContain("cli.cjs");
    expect(loaded.filter((name) => name.startsWith("chunk-"))).toEqual([]);
  }, 15_000);

  test("only dist/complete.cjs carries the completion engine", () => {
    // `dist/bin.cjs` runs `__complete` from `dist/complete.cjs`, so no CLI
    // chunk needs a copy. The marker is a completion description from
    // `src/lib/complete.ts`; `complete.cjs` has it, so the check is live.
    const marker = "every IPv4 interface";
    const dist = join(ROOT_DIR, "dist");
    const withMarker = readdirSync(dist).filter(
      (name) =>
        name.endsWith(".cjs") &&
        readFileSync(join(dist, name), "utf-8").includes(marker),
    );
    expect(withMarker).toEqual(["complete.cjs"]);
  });

  test("a command loads only its own chunks", async () => {
    // `dist/bin.cjs` runs `cli.cjs`, whose commands are chunks of their own
    const { stdout, stderr, exitCode } = await spawnCollect(
      "node",
      [
        "-e",
        `const fs = require("node:fs");
        const readFileSync = fs.readFileSync;
        const read = new Set();
        fs.readFileSync = function (path, ...rest) {
          if (typeof path === "string" && /\\.[cm]?js$/.test(path)) read.add(path);
          return readFileSync.call(this, path, ...rest);
        };
        process.on("exit", () => process.stderr.write("\\n" + JSON.stringify([...read])));
        process.argv.splice(1, 0, ${JSON.stringify(BUNDLE_BIN_PATH)});
        require(process.argv[1]);`,
        "issue",
        "list",
        "--help",
      ],
      { cwd: ROOT_DIR, env: { ...process.env, SENTRY_CLI_NO_TELEMETRY: "1" } },
    );

    expect(exitCode).toBe(0);
    expect(stdout).toContain("sentry issue list");
    const read = JSON.parse(
      stderr.slice(stderr.lastIndexOf("\n") + 1),
    ) as string[];
    const chunks = readdirSync(join(ROOT_DIR, "dist")).filter(
      (name) => name.startsWith("chunk-") && name.endsWith(".cjs"),
    );
    const readChunks = read.filter((path) =>
      basename(path).startsWith("chunk-"),
    );
    expect(read.map((path) => basename(path))).toContain("cli.cjs");
    expect(readChunks.length).toBeGreaterThan(0);
    // Not every command: well under half of the CLI's chunks
    expect(readChunks.length).toBeLessThan(chunks.length / 2);
  }, 15_000);

  test("debug-files parses with the Brotli-compressed DIF parser WASM", async () => {
    // A copy of dist/ outside the repository, run without the NODE_PATH of
    // the pnpm bin shims, can't fall back to the installed @sentry/symbolic,
    // so the parser must come from dist/vendor/symbolic_bg.wasm.br.
    const dir = await mkdtemp(join(tmpdir(), "sentry-dist-"));
    try {
      await cp(join(ROOT_DIR, "dist"), join(dir, "dist"), { recursive: true });
      const symbols = join(dir, "example.sym");
      await writeFile(
        symbols,
        [
          "MODULE Linux x86_64 0F13A5DA412AFBF7C8662048F3294F3D0 example",
          "FUNC 1000 10 0 main",
        ].join("\n"),
      );
      const { stdout, stderr, exitCode } = await spawnCollect(
        "node",
        [join(dir, "dist/bin.cjs"), "debug-files", "check", symbols, "--json"],
        {
          cwd: dir,
          env: {
            ...process.env,
            NODE_PATH: "",
            SENTRY_CONFIG_DIR: join(dir, "config"),
            SENTRY_CLI_NO_TELEMETRY: "1",
          },
        },
      );

      expect(stderr).toBe("");
      expect(exitCode).toBe(0);
      expect(JSON.parse(stdout)).toMatchObject({
        fileFormat: "breakpad",
        objects: [{ debugId: "0f13a5da-412a-fbf7-c866-2048f3294f3d" }],
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test("an ES module bundle that inlines the library runs commands", async () => {
    // A consumer that bundles `sentry` into its own ES module, instead of
    // loading it from node_modules, has to follow every chunk require. The
    // output lives where no chunk of dist/ is. esbuild needs the usual
    // `require` banner for the Node built-ins in CommonJS code.
    const dir = await mkdtemp(join(tmpdir(), "sentry-inlined-"));
    try {
      const entry = join(dir, "app.mjs");
      await writeFile(
        entry,
        [
          `import createSentrySDK from ${JSON.stringify(join(ROOT_DIR, "dist/index.mjs"))};`,
          'const sdk = createSentrySDK({ token: "" });',
          'console.log(JSON.stringify(await sdk.run("--version")));',
        ].join("\n"),
      );
      const outfile = join(dir, "out/app.mjs");
      await build({
        entryPoints: [entry],
        outfile,
        bundle: true,
        platform: "node",
        format: "esm",
        logLevel: "silent",
        banner: {
          js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
        },
      });
      const { stdout, stderr, exitCode } = await spawnCollect(
        "node",
        [outfile],
        {
          cwd: dir,
          env: {
            ...process.env,
            NODE_PATH: "",
            SENTRY_CONFIG_DIR: join(dir, "config"),
            SENTRY_CLI_NO_TELEMETRY: "1",
          },
        },
      );

      expect(stderr).toBe("");
      expect(exitCode).toBe(0);
      expect(JSON.parse(stdout)).toBe(pkg.version);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);

  // Each wizard is a lazy chunk, and a dependency that esbuild leaves as a
  // runtime require() only fails once that chunk loads. `xcode` → `simple-plist`
  // left `require("bplist-creator")` unbundled, so `reactNative` and `ios`
  // crashed on start while `--version` and unit tests (run from source) passed.
  test.each(INTEGRATION_IDS.filter(hasWizardRunner))(
    "wizard %s starts without missing modules",
    async (integration) => {
      // An empty directory, and no terminal: the wizard shows its intro,
      // then stops at the first question. Spotlight skips the Sentry login.
      const cwd = await mkdtemp(join(tmpdir(), "sentry-wizard-smoke-"));
      try {
        const { stdout, stderr } = await spawnCollect(
          "node",
          [BUNDLE_BIN_PATH, "wizard", integration],
          {
            cwd,
            closeStdin: true,
            env: {
              ...process.env,
              SENTRY_SPOTLIGHT: "1",
              SENTRY_CLI_NO_TELEMETRY: "1",
            },
          },
        );
        const output = stdout + stderr;
        expect(output).not.toContain("Cannot find module");
        expect(output).not.toContain("MODULE_NOT_FOUND");
        expect(output).not.toContain("ERR_UNKNOWN_BUILTIN_MODULE");
        expect(output).toMatch(/Sentry .*Wizard/);
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    },
    15_000,
  );
});
