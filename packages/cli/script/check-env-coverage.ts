/**
 * Environment variable documentation coverage.
 *
 * Scans the source tree and the install scripts (`install`, `install.ps1`) for
 * environment variables they read and fails if any user-facing variable is
 * missing from `ENV_VAR_REGISTRY` (src/lib/env-registry.ts), which is the
 * single source of truth for the generated `configuration.md` docs.
 *
 * This closes the class of "code reads an env var but the docs never mention it"
 * bugs: a new `getEnv().SENTRY_FOO` read forces a deliberate choice — either
 * document it in the registry, or mark it internal in INTERNAL_ENV_VARS below.
 *
 * A variable counts as user-facing when its name starts with `SENTRY_` or is one
 * of the well-known cross-tool vars in PUBLIC_ENV_VARS. Internal plumbing,
 * test-only hooks, and vars inherited from the SDK are listed (with a reason) in
 * INTERNAL_ENV_VARS so their exclusion is explicit and reviewable.
 *
 * It also fails when any file under src/ names a prefix in
 * RETIRED_ENV_PREFIXES, such as the `SENTRY_WIZARD_*` vars of `@sentry/wizard`.
 *
 * Usage:
 *   pnpm ts script/check-env-coverage.ts
 *
 * Exit codes:
 *   0 - Every user-facing env var read by the CLI or an installer is documented
 *       or explicitly internal
 *   1 - Coverage gap, redundant allowlist entry, stale allowlist entry, or a
 *       retired env var prefix (RETIRED_ENV_PREFIXES) under src/
 */

import { globSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ENV_VAR_REGISTRY } from "../src/lib/env-registry.js";
import { logger } from "../src/lib/logger.js";
import { mapBounded } from "../src/lib/fan-out.js";
import { CONCURRENCY_LIMIT } from "../src/lib/scan/constants.js";

/**
 * Well-known env vars that don't start with `SENTRY_` but are still part of the
 * CLI's documented, user-facing surface. Anything read here must be in the
 * registry too.
 */
const PUBLIC_ENV_VARS = new Set([
  "DO_NOT_TRACK",
  "NO_COLOR",
  "FORCE_COLOR",
  "NODE_EXTRA_CA_CERTS",
]);

/**
 * Env vars the CLI reads but intentionally keeps out of the user-facing docs.
 * Each needs a one-line reason so the exclusion is a deliberate, reviewable
 * decision rather than an oversight. Keep this list minimal.
 */
const INTERNAL_ENV_VARS = new Map<string, string>([
  [
    "SENTRY_ENVIRONMENT",
    "bash-hook traceback template only; inherited SDK convention",
  ],
  [
    "SENTRY_TRACES_SAMPLE_RATE",
    "inherited from the SDK when spawning subprocesses, not a CLI config knob",
  ],
  ["SENTRY_DIST", "react-native xcode build var, mirrors legacy sentry-cli"],
  [
    "SENTRY_LOCAL_CAPTURING_OUTPUT",
    "set by `local run` for the app whose output it records, not a user setting",
  ],
  [
    "SENTRY_LOCAL_DETACHED",
    "set by `local run --detach` for its background process, not a user setting",
  ],
  [
    "SENTRY_SCAN_DISABLE_WORKERS",
    "internal scanner performance tuning, not user-facing",
  ],
  [
    "SENTRY_CLI_INTEGRATION_TEST_VERSION_OVERRIDE",
    "integration-test-only version override",
  ],
  [
    "SENTRY_CLI_NO_PERSISTENCE",
    "set by createSentrySDK() unless persist: true, for one invocation",
  ],
  [
    "SENTRY_CLI_SCOPE_ORG",
    "set by createSentrySDK({ limitToTarget: true }), for one invocation",
  ],
  [
    "SENTRY_CLI_SCOPE_PROJECT",
    "set by createSentrySDK({ limitToTarget: true }), for one invocation",
  ],
  ["SENTRY_RN_BUNDLE_COMMAND", "internal react-native wrapper plumbing"],
  ["SENTRY_RN_NO_DEBUG_ID", "internal react-native wrapper plumbing"],
  ["SENTRY_RN_REAL_HERMES_CLI_PATH", "internal react-native wrapper plumbing"],
  ["SENTRY_RN_REAL_NODE_BINARY", "internal react-native wrapper plumbing"],
  ["SENTRY_RN_SOURCEMAP_REPORT", "internal react-native wrapper plumbing"],
]);

/**
 * Env var prefixes the CLI dropped on purpose. No file under src/ may name
 * one, read or not, so none comes back as a hidden alias. Each has a reason.
 */
const RETIRED_ENV_PREFIXES = new Map<string, string>([
  [
    "SENTRY_WIZARD_",
    "`sentry wizard` takes `<org>/<project>` and the integration as positionals, and reads only the CLI's own env vars (SENTRY_URL, SENTRY_SPOTLIGHT, SENTRY_LOG_LEVEL)",
  ],
]);

const registryNames = new Set(ENV_VAR_REGISTRY.map((entry) => entry.name));

/**
 * Env-var-looking names read off an env object via member access, e.g.
 * `getEnv().SENTRY_ORG`, `process.env.NO_COLOR`, `ctx.env.SENTRY_HOST`,
 * `someEnv.SENTRY_DSN`. The leading alternation matches the standard accessors
 * plus any identifier ending in `env`/`Env` (the repo's env-copy convention).
 */
const ENV_MEMBER_RE =
  /(?:getEnv\(\)|process\.env|ctx\.env|\b\w*[eE]nv)\??\.([A-Za-z_][A-Za-z0-9_]*)/g;

/**
 * Env-var reads via bracket access, e.g. `getEnv()["SENTRY_LOG_LEVEL"]` or
 * `getEnv()[CONFIG_DIR_ENV_VAR]`. The index is either a string literal or an
 * identifier resolved through the constant map built below.
 */
const ENV_BRACKET_RE =
  /(?:getEnv\(\)|process\.env|ctx\.env|\b\w*[eE]nv)\??\[\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z_][A-Za-z0-9_]*))\s*\]/g;

/** `const FOO_ENV_VAR = "SENTRY_FOO";` — resolves bracket reads by constant. */
const ENV_CONST_RE =
  /\bconst\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:"([^"]+)"|'([^']+)')/g;

function isUserFacing(name: string): boolean {
  return name.startsWith("SENTRY_") || PUBLIC_ENV_VARS.has(name);
}

const files = globSync("src/**/*.ts", {
  exclude: ["src/generated/**", "**/*.test.ts"],
});

// Pass 1: resolve `const X = "SENTRY_..."` declarations across the tree so that
// bracket reads indexed by a constant can be mapped back to a literal name.
const constMap = new Map<string, string>();
const fileContents = new Map<string, string>();
for (const { file, content } of await mapBounded(
  files,
  async (file) => ({ file, content: await readFile(file, "utf-8") }),
  CONCURRENCY_LIMIT,
)) {
  fileContents.set(file, content);
  for (const match of content.matchAll(ENV_CONST_RE)) {
    const [, name] = match;
    const value = match.at(2) ?? match.at(3);
    if (name && value && isUserFacing(value)) {
      constMap.set(name, value);
    }
  }
}

/** name -> first "file:line" where it is read (for actionable error output). */
const referenced = new Map<string, string>();

function record(name: string, file: string, content: string, index: number) {
  if (!isUserFacing(name) || referenced.has(name)) {
    return;
  }
  const line = content.slice(0, index).split("\n").length;
  referenced.set(name, `${file}:${line}`);
}

for (const [file, content] of fileContents) {
  for (const match of content.matchAll(ENV_MEMBER_RE)) {
    const [, name] = match;
    if (name) {
      record(name, file, content, match.index);
    }
  }
  for (const match of content.matchAll(ENV_BRACKET_RE)) {
    const ident = match[3];
    const name =
      match.at(1) ?? match.at(2) ?? (ident ? constMap.get(ident) : undefined);
    if (name) {
      record(name, file, content, match.index);
    }
  }
}

// ---------------------------------------------------------------------------
// Install scripts: they run before the CLI exists, so src/ never reads their
// variables. Script-local assignments (`SENTRY_DSN_KEY="..."`) are constants,
// not inputs.
// ---------------------------------------------------------------------------

const INSTALLERS: readonly { file: string; read: RegExp; assign?: RegExp }[] = [
  {
    file: "install",
    read: /\$\{?(SENTRY_[A-Z0-9_]+)/g,
    assign: /^\s*(?:local\s+)?(SENTRY_[A-Z0-9_]+)=/gm,
  },
  { file: "install.ps1", read: /\$env:(SENTRY_[A-Z0-9_]+)/g },
];

/** name -> first "file:line" where an installer reads it. */
const installerReads = new Map<string, string>();

const installerContents = await Promise.all(
  INSTALLERS.map(({ file }) => readFile(file, "utf-8")),
);
for (const [index, { file, read, assign }] of INSTALLERS.entries()) {
  const content = installerContents[index] ?? "";
  const assigned = new Set(
    assign ? [...content.matchAll(assign)].map((m) => m[1]) : [],
  );
  for (const match of content.matchAll(read)) {
    const name = match[1];
    if (!name || assigned.has(name) || installerReads.has(name)) {
      continue;
    }
    const line = content.slice(0, match.index).split("\n").length;
    installerReads.set(name, `${file}:${line}`);
  }
}

const errors: string[] = [];

for (const [name, location] of installerReads) {
  if (!registryNames.has(name)) {
    errors.push(
      `Undocumented installer env var: ${name} (read at ${location})\n` +
        "    Add it to ENV_VAR_REGISTRY in src/lib/env-registry.ts (with `installOnly: true`\n" +
        "    if the CLI itself never reads it) so it appears in configuration.md.",
    );
  }
}

// A user-facing var read in code must be documented or explicitly internal.
for (const [name, location] of referenced) {
  if (registryNames.has(name) || INTERNAL_ENV_VARS.has(name)) {
    continue;
  }
  errors.push(
    `Undocumented env var: ${name} (read at ${location})\n` +
      "    Add it to ENV_VAR_REGISTRY in src/lib/env-registry.ts so it appears in configuration.md,\n" +
      "    or add it to INTERNAL_ENV_VARS in this script with a reason if it is internal-only.",
  );
}

// A name can't be both documented and internal.
for (const name of INTERNAL_ENV_VARS.keys()) {
  if (registryNames.has(name)) {
    errors.push(
      `Contradictory entry: ${name} is in both ENV_VAR_REGISTRY and INTERNAL_ENV_VARS. ` +
        "Remove it from INTERNAL_ENV_VARS.",
    );
  }
}

// Keep the allowlist honest: drop entries no longer read anywhere.
for (const name of INTERNAL_ENV_VARS.keys()) {
  if (!referenced.has(name)) {
    errors.push(
      `Stale INTERNAL_ENV_VARS entry: ${name} is no longer read in src/. Remove it.`,
    );
  }
}

// Every file type under src/, generated files included, not just the env
// reads above: a retired name in a string or a comment fails too.
const srcFiles = globSync("src/**/*", { withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name));
for (const { file, content } of await mapBounded(
  srcFiles,
  async (file) => ({ file, content: await readFile(file, "utf-8") }),
  CONCURRENCY_LIMIT,
)) {
  for (const [prefix, reason] of RETIRED_ENV_PREFIXES) {
    const index = content.indexOf(prefix);
    if (index !== -1) {
      const line = content.slice(0, index).split("\n").length;
      errors.push(
        `Retired env var prefix: ${prefix} (at ${file}:${line})\n` +
          `    Remove it: ${reason}.`,
      );
    }
  }
}

if (errors.length > 0) {
  logger.error(
    [
      `Found ${errors.length} env var coverage issue(s):\n`,
      ...errors.map((err) => `  ✗ ${err}\n`),
    ].join("\n"),
  );
  process.exit(1);
}

logger.success(
  `All ${referenced.size} user-facing env var(s) read in src/ and ` +
    `${installerReads.size} read by the installers are documented ` +
    `(${registryNames.size} in registry, ${INTERNAL_ENV_VARS.size} internal).`,
);
