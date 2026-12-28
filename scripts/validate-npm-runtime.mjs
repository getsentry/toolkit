/**
 * Installs a packed CLI and runs it under the current Node.js, without
 * rebuilding. CI runs it once per supported Node.js version.
 *
 * RUNTIME_PACKAGE_DIR (default `$RUNNER_TEMP/npm-package`) holds the one
 * packed `.tgz`. Tarballs in its `optional/` folder are installed with it:
 * workspace optional dependencies, such as @sentry/cli-sqlite-wasm, that the
 * registry may not have yet. RUNTIME_PACKAGE and RUNTIME_BIN name the package
 * and its binary. Set RUNTIME_EXEC (for example `bun`) to run the binary with
 * another runtime.
 */

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { smokeTest } from "./cli-binary-smoke.mjs";

const MAX_PACKAGE_BYTES = 50 * 1024 * 1024;

const SDK_CHECK = `
  if (typeof sdk.default !== "function" || typeof sdk.createSentrySDK !== "function") {
    throw new Error("Missing SDK exports");
  }`;

function tarballsIn(directory) {
  if (!existsSync(directory)) {
    return [];
  }
  return readdirSync(directory)
    .filter((name) => name.endsWith(".tgz"))
    .sort()
    .map((name) => join(directory, name));
}

/**
 * Returns the packed package in `packageDir`, then the optional tarballs to
 * install with it. Throws unless there is exactly one non-empty package of at
 * most 50 MB.
 */
export function findTarballs(packageDir) {
  const packages = tarballsIn(packageDir);
  if (packages.length !== 1) {
    throw new Error(
      `Expected one .tgz in ${packageDir}, found ${packages.length}`,
    );
  }
  const size = statSync(packages[0]).size;
  if (size === 0 || size > MAX_PACKAGE_BYTES) {
    throw new Error(`${packages[0]} is ${size} bytes`);
  }
  return [packages[0], ...tarballsIn(join(packageDir, "optional"))];
}

function check(command, args, options) {
  const result = spawnSync(command, args, { encoding: "utf8", ...options });
  if (result.error || result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed: ${result.error?.message ?? `exit ${result.status}`}\n${result.stdout}${result.stderr}`,
    );
  }
  return result.stdout.trim();
}

function required(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is required`);
  }
  return value;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const packageName = required("RUNTIME_PACKAGE");
  const binaryName = required("RUNTIME_BIN");
  const runtime = process.env.RUNTIME_EXEC || undefined;
  const tarballs = findTarballs(
    process.env.RUNTIME_PACKAGE_DIR ||
      join(required("RUNNER_TEMP"), "npm-package"),
  );

  const nodeVersion = check(runtime ?? "node", ["-p", "process.versions.node"]);
  const prefix = join(
    required("RUNNER_TEMP"),
    `runtime-${runtime ?? "node"}-${nodeVersion}`,
  );
  check("npm", [
    "install",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "--prefix",
    prefix,
    ...tarballs,
  ]);

  const env = { ...process.env, RUNTIME_PACKAGE: packageName };
  check(
    "node",
    [
      "--input-type=module",
      "--eval",
      `const sdk = await import(process.env.RUNTIME_PACKAGE);${SDK_CHECK}`,
    ],
    { cwd: prefix, env },
  );
  check(
    "node",
    ["--eval", `const sdk = require(process.env.RUNTIME_PACKAGE);${SDK_CHECK}`],
    { cwd: prefix, env },
  );

  const { version } = JSON.parse(
    readFileSync(
      join(prefix, "node_modules", packageName, "package.json"),
      "utf8",
    ),
  );
  const configDir = join(prefix, "config");
  mkdirSync(configDir, { recursive: true });
  process.env.SENTRY_CONFIG_DIR = configDir;
  for (const name of [
    "SENTRY_AUTH_TOKEN",
    "SENTRY_TOKEN",
    "SENTRY_FORCE_ENV_TOKEN",
  ]) {
    process.env[name] = "";
  }

  const binary = join(prefix, "node_modules", ".bin", binaryName);
  const problems = smokeTest(binary, { expectedVersion: version, runtime });
  for (const problem of problems) {
    console.error(`::error::${problem}`);
  }
  if (problems.length > 0) {
    process.exit(1);
  }
  console.log(
    `${packageName} ${version} runs on ${runtime ? `${runtime} (Node.js ${nodeVersion})` : `Node.js ${nodeVersion}`}`,
  );
}
