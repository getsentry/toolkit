#!/usr/bin/env node
// `@spotlightjs/spotlight` 5 runs `sentry local` from the Sentry CLI, which
// replaced it. Old commands and flags are translated to `sentry local`'s
// syntax; stdio, the exit code, and signals pass through unchanged.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { constants } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const MIGRATION_URL = "https://cli.sentry.dev/migrating-from-spotlight/";

const NOTICE = `\`spotlight\` is deprecated. Use \`sentry local\` instead: ${MIGRATION_URL}`;

/** What `spotlight mcp` prints, since `sentry local` has no MCP server. */
const MCP_GUIDANCE = `\`spotlight mcp\` has no replacement: \`sentry local\` has no MCP server. Agents use the CLI instead:
  sentry local run --session <name> -- <command>
  sentry issue list @local/<name> --json
  sentry log list @local/<name> --json
  sentry trace list @local/<name> --json
To keep using \`spotlight mcp\`, pin Spotlight 4: npx -y @spotlightjs/spotlight@4 mcp
See ${MIGRATION_URL}#agents-instead-of-spotlight-mcp`;

/**
 * How long the first SIGINT waits before it is passed on. Ctrl-C signals the
 * terminal's whole foreground process group, so the CLI has that one already,
 * and a second SIGINT means "force quit" to it. A SIGINT sent to this process
 * alone, such as `kill -INT`, still reaches the CLI after the wait.
 */
const INTERRUPT_GRACE_MS = 3000;

/**
 * Find the `sentry` package's bin script. Its `exports` don't include
 * `package.json`, so resolve its entry point and walk up to its manifest.
 * Resolving works in `node_modules` installs and under Yarn Plug'n'Play.
 *
 * @returns {string | undefined}
 */
function findSentryBin() {
  let dir;
  try {
    dir = dirname(createRequire(import.meta.url).resolve("sentry"));
  } catch {
    return undefined;
  }
  while (true) {
    const manifestPath = join(dir, "package.json");
    if (existsSync(manifestPath)) {
      /** @type {{ name?: string, bin?: string | Record<string, string> }} */
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      if (manifest.name === "sentry") {
        const bin =
          typeof manifest.bin === "string"
            ? manifest.bin
            : manifest.bin?.["sentry"];
        return bin === undefined ? undefined : resolve(dir, bin);
      }
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return undefined;
    }
    dir = parent;
  }
}

/**
 * Spotlight 4's options, as its CLI declared them. Arguments are tokenized
 * with these the way Spotlight's own first pass did, so option values,
 * `--flag=value`, `-p3000` and grouped short flags read the same.
 *
 * @type {import("node:util").ParseArgsConfig["options"]}
 */
const SPOTLIGHT_OPTIONS = {
  port: { type: "string", short: "p" },
  debug: { type: "boolean", short: "d" },
  format: { type: "string", short: "f" },
  "allowed-origin": { type: "string", short: "A", multiple: true },
  "stdio-mcp": { type: "boolean" },
  open: { type: "boolean", short: "o" },
  help: { type: "boolean", short: "h" },
};

/** Spotlight commands, by the `sentry local` subcommand they become. */
const SUBCOMMANDS = new Map([
  ["server", "serve"],
  ["tail", "serve"],
  ["run", "run"],
]);

/** `spotlight tail` types, by the `sentry local -f` filter they become. */
const TAIL_FILTERS = new Map([
  ["errors", "error"],
  ["traces", "transaction"],
  ["logs", "log"],
]);

/** Spotlight formats that `sentry local` lacks, by the format they become. */
const FORMAT_FALLBACKS = new Map([
  ["md", "human"],
  ["logfmt", "json"],
]);

/** `spotlight tail` types that meant every type, which is no filter. */
const EVERYTHING = new Set(["everything", "all", "*"]);

/**
 * Translate `spotlight` arguments to `sentry local` arguments. `mcp` is set
 * when the arguments asked for `spotlight mcp`, which has no translation.
 *
 * @param {readonly string[]} args
 * @param {NodeJS.ProcessEnv} env
 * @returns {{ args: string[], mcp: boolean, notices: string[] }}
 */
function translateArgs(args, env) {
  /** @type {string[]} */
  const notices = [];
  const { tokens } = parseArgs({
    args: [...args],
    options: SPOTLIGHT_OPTIONS,
    allowPositionals: true,
    strict: false,
    tokens: true,
  });

  // Like Spotlight, the first positional is the command, and for `run`
  // everything from the next positional on is the command to run.
  const positionalTokens = tokens.filter(
    (token) => token.kind === "positional",
  );
  let command = positionalTokens[0]?.value;
  /** @type {string[]} */
  let runCommand = [];
  let end = args.length;
  if (command === "run") {
    const cutOff = positionalTokens[1];
    if (cutOff !== undefined) {
      end = cutOff.index;
      runCommand = args.slice(end);
    }
  }

  /** @type {string[]} */
  const flags = [];
  /** @type {string[]} */
  const positionals = [];
  let help = false;
  let mcp = false;
  // Spotlight turned debug logging on for any SPOTLIGHT_DEBUG value.
  let debug = Boolean(env["SPOTLIGHT_DEBUG"]);
  for (const token of tokens) {
    if (token.index >= end || token.kind === "option-terminator") {
      continue;
    }
    if (token.kind === "positional") {
      positionals.push(token.value);
      continue;
    }
    const { name, rawName, value } = token;
    /** @param {...string} translated */
    const withValue = (...translated) => {
      if (value === undefined) {
        notices.push(`Ignoring ${rawName}: it needs a value.`);
      } else {
        flags.push(...translated, value);
      }
    };
    if (name === "port") {
      withValue("-p");
    } else if (name === "open") {
      flags.push("-o");
    } else if (name === "debug") {
      debug = true;
    } else if (name === "help") {
      help = true;
    } else if (name === "stdio-mcp") {
      mcp = true;
    } else if (name === "format") {
      const format = value?.toLowerCase() ?? "";
      const fallback = FORMAT_FALLBACKS.get(format);
      if (fallback !== undefined) {
        notices.push(
          `\`sentry local\` has no ${format} format; using -F ${fallback} instead.`,
        );
        flags.push("-F", fallback);
      } else {
        withValue("-F");
      }
    } else if (name === "allowed-origin") {
      if (value === undefined) {
        notices.push(`Ignoring ${rawName}: it needs a value.`);
      }
      // Spotlight split each value on commas too.
      for (const origin of (value ?? "").split(",")) {
        if (origin.trim() !== "") {
          flags.push("--allowed-origin", origin.trim());
        }
      }
    } else {
      const arg = token.inlineValue ? `${rawName}=${value}` : rawName;
      notices.push(
        `Passing ${rawName} to \`sentry local\` unchanged: \`spotlight\` had no such option.`,
      );
      flags.push(arg);
    }
  }
  positionals.shift();
  if (debug) {
    flags.push("--log-level", "debug");
  }

  // `spotlight help <command>` is `spotlight <command> --help`.
  if (command === "help") {
    help = true;
    command = positionals.shift();
  }
  // Spotlight read a lone number as the port, as in `spotlight 3000`.
  if (
    command !== undefined &&
    /^\d{1,5}$/.test(command) &&
    positionals.length === 0
  ) {
    flags.unshift("-p", command);
    command = undefined;
  }
  if (command === "mcp") {
    mcp = true;
  }
  if (mcp) {
    return { args: [], mcp, notices };
  }

  /** @type {string[]} */
  const filters = [];
  if (command === "tail") {
    const types = positionals.splice(0).map((type) => type.toLowerCase());
    if (!types.some((type) => EVERYTHING.has(type))) {
      for (const type of types) {
        const filter = TAIL_FILTERS.get(type);
        if (type === "attachments") {
          notices.push(
            "Ignoring the attachments type: `sentry local` has no attachments filter.",
          );
        } else if (filter === undefined) {
          notices.push(
            `Passing the ${type} type to \`sentry local\` as -f ${type}: \`spotlight tail\` had no such type.`,
          );
          filters.push("-f", type);
        } else {
          filters.push("-f", filter);
        }
      }
    }
  }

  // Plain `spotlight --help` lists every command, as `sentry local --help`
  // does.
  const subcommand =
    command === undefined && help
      ? []
      : [SUBCOMMANDS.get(command ?? "server") ?? command ?? "serve"];
  if (command !== undefined && !SUBCOMMANDS.has(command)) {
    notices.push(
      `Passing ${command} to \`sentry local\` unchanged: \`spotlight\` had no such command.`,
    );
  } else if (positionals.length > 0) {
    notices.push(
      `Passing ${positionals.join(" ")} to \`sentry local\` unchanged: \`spotlight ${command ?? "server"}\` takes no arguments.`,
    );
  }
  return {
    args: [
      ...subcommand,
      ...positionals,
      ...flags,
      ...filters,
      ...(help ? ["--help"] : []),
      ...(runCommand.length > 0 ? ["--", ...runCommand] : []),
    ],
    mcp,
    notices,
  };
}

process.stderr.write(`${NOTICE}\n`);
const translated = translateArgs(process.argv.slice(2), process.env);
for (const notice of translated.notices) {
  process.stderr.write(`${notice}\n`);
}
if (translated.mcp) {
  process.stderr.write(`${MCP_GUIDANCE}\n`);
  process.exit(1);
}

const sentryBin = findSentryBin();
if (sentryBin === undefined) {
  process.stderr.write(
    "Could not find the `sentry` package. Run `npx sentry local` instead.\n",
  );
  process.exit(1);
}

const child = spawn(
  process.execPath,
  [sentryBin, "local", ...translated.args],
  { stdio: "inherit" },
);

let interrupts = 0;
/** @type {NodeJS.Timeout | undefined} */
let interruptFallback;
const onSigint = () => {
  interrupts += 1;
  clearTimeout(interruptFallback);
  if (interrupts > 1) {
    child.kill("SIGINT");
    return;
  }
  interruptFallback = setTimeout(
    () => child.kill("SIGINT"),
    INTERRUPT_GRACE_MS,
  );
};
const onSigterm = () => child.kill("SIGTERM");
// Closing the terminal sends SIGHUP. Pass it on, so the server doesn't keep
// holding its port after this process is gone.
const onSighup = () => child.kill("SIGHUP");
process.on("SIGINT", onSigint);
process.on("SIGTERM", onSigterm);
process.on("SIGHUP", onSighup);

child.on("error", (error) => {
  process.stderr.write(`Could not start the Sentry CLI: ${error.message}\n`);
  process.exit(1);
});

child.on("exit", (code, signal) => {
  clearTimeout(interruptFallback);
  process.off("SIGINT", onSigint);
  process.off("SIGTERM", onSigterm);
  process.off("SIGHUP", onSighup);
  if (signal === null) {
    process.exit(code ?? 1);
  }
  // End this process with the same signal, so callers see how the CLI ended.
  process.kill(process.pid, signal);
  // Only reached where the signal doesn't end the process, such as Windows.
  process.exit(128 + constants.signals[signal]);
});
