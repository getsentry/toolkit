/**
 * sentry local run
 *
 * Run a command with the local dev server enabled. Injects
 * `SENTRY_SPOTLIGHT` (read by the Node.js, Python, and Ruby SDKs, and by
 * PHP through its `spotlight` option) plus the
 * framework-prefixed client variants (`NEXT_PUBLIC_SENTRY_SPOTLIGHT`,
 * `VITE_SENTRY_SPOTLIGHT`, etc.) so the spotlight URL also reaches
 * browser bundles. Browser SDKs do not read those variants yet; the app
 * passes the URL to `spotlightBrowserIntegration` itself.
 *
 * If no server is already running on the target port, one is started
 * automatically in the background and shut down when the child exits.
 * If a Local or Spotlight receiver is already running, this command attaches
 * to it as an SSE consumer so events still tail to the terminal. Another
 * process on the default port makes it capture on a free port instead.
 */

import {
  type ChildProcess,
  type StdioOptions,
  spawn,
} from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { Writable } from "node:stream";
import { basename, join, resolve, win32 } from "node:path";
import { isatty } from "node:tty";
import type { Hono } from "hono";
import type { SentryContext } from "../../context.js";
import { sentry } from "../../lib/app-identity.js";
import {
  appIsRunning,
  signalApp,
  startsOwnProcessGroup,
  terminalSignalsProcess,
} from "../../lib/child-signals.js";
import { buildCommand } from "../../lib/command.js";
import { detectFromEnv } from "../../lib/dsn/env.js";
import { detectFromAllEnvFiles } from "../../lib/dsn/env-file.js";
import {
  choiceParser,
  parseBindHost,
  parseText,
  textParser,
} from "../../lib/completion-target.js";
import { detectAgent } from "../../lib/detect-agent.js";
import { detectDevCommand } from "../../lib/dev-script.js";
import {
  CliError,
  EXIT,
  PORT_HELD_BY_DAEMON_FIELD,
  PORT_IN_USE_FIELD,
  signalExitCode,
  ValidationError,
  VerifyFailedError,
  stringifyUnknown,
} from "../../lib/errors.js";
import {
  blue,
  bold,
  cyan,
  green,
  magenta,
  yellow,
} from "../../lib/formatters/colors.js";
import {
  FILTER_VALUES,
  type FilterValue,
  createReplayTracker,
  envelopeHasTelemetry,
  formatEnvelopeLines,
  formatEnvelopeLinesJson,
  type FormatValue,
  printLocalViewerHint,
  commandArg,
  LOCAL_EVENT_SCHEMA_VERSION,
  sanitize,
} from "../../lib/formatters/local.js";
import { logger } from "../../lib/logger.js";
import { spawnFailureError } from "../../lib/spawn-failure.js";
import { spawnUserCommand, windowsEnvKey } from "../../lib/windows-spawn.js";
import {
  injectWranglerSpotlightBinding,
  wranglerInjectedMessage,
  wranglerSetupHint,
} from "../../lib/wrangler.js";
import {
  createLocalDaemonSession,
  type LocalDaemonSession,
  leasedStreamUrl,
  processSessionUrls,
  releaseLocalDaemonSession,
  reportLocalDaemonProcesses,
  warnMaxEnvelopesIgnoredOnJoin,
} from "./daemon.js";
import { receiverEnvelopeSender } from "./receiver-ingest.js";
import {
  appIngestPath,
  buildApp,
  consumeSSE,
  type ConsumeSSEOptions,
  DEFAULT_PORT,
  isLoopbackHost,
  isServerRunning,
  configureExistingRetention,
  type JsonOutput,
  LOCAL_FORMAT_FLAG,
  LOCAL_TAIL_OUTPUT,
  parseFilter,
  parsePort,
  writeTailLine,
  tryListen,
} from "./server.js";
import {
  ALLOWED_ORIGIN_FLAG,
  validateAllowedOriginsScope,
  warnAllowedOriginsIgnored,
} from "./allowed-origins.js";
import {
  formatLocalServerUrl,
  openLocalUiIfRequested,
  validateOpenHost,
  validateSessionHost,
} from "./ui.js";

import {
  createLocalRetentionBuffer,
  OPTIONAL_MAX_ENVELOPES_FLAG,
} from "./retention-buffer.js";
import { createRecordStream } from "../../lib/record-stream.js";
import type { LocalObservation } from "../../output-schemas/local.js";
import {
  createArrivalTracker,
  likelyDsnOnly,
  localDsn,
  nothingArrivedNotice,
} from "./run-arrivals.js";
import { startPlaceholderDsn } from "./placeholder-dsn.js";
import {
  createTraceLinkTracker,
  type TraceLink,
  type TraceLinkEnvelope,
  type TraceLinkSpan,
  type TraceLinkTracker,
} from "./trace-links.js";
import {
  createOutputCapture,
  insideOutputCapture,
  type OutputCapture,
  outputCaptureEnv,
  prefixLines,
  tailShowsContainer,
} from "./output-capture.js";
import { readProcessCompose } from "./process-compose.js";
import {
  type DependencyState,
  dependencyStatus,
} from "./process-dependencies.js";
import {
  checkAppNames,
  type NamedCommand,
  parseAppFlag,
  SINGLE_COMMAND_NAME,
} from "./process-names.js";
import { startProbe } from "./readiness-probe.js";
import {
  DETACHED_RUN_TYPE,
  startDetachedRun,
  takeDetachedMarker,
  validateDetach,
} from "./detached-run.js";
import { formatLocalProcessList } from "../../lib/formatters/local-lists.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import type { LocalProcess } from "../../output-schemas/local.js";

type RunFlags = {
  /** Omitted unless the user passed `--port`; plain runs then use {@link DEFAULT_PORT}. */
  readonly port?: number;
  readonly host: string;
  readonly verify: boolean;
  readonly timeout: number;
  readonly filter?: readonly FilterValue[];
  /** Set from `-F json` too, like `info --config-status-json` does */
  json: boolean;
  readonly fields?: string[];
  /** Hidden: `-F json` is `--json`. */
  readonly format: FormatValue;
  readonly attributes: boolean;
  readonly open: boolean;
  readonly session?: string;
  readonly "max-envelopes"?: number;
  readonly "capture-output": boolean;
  readonly "allowed-origin"?: readonly string[];
  /** `--app name=command` values, one per process. */
  readonly app?: readonly NamedCommand[];
  readonly detach: boolean;
  readonly wait: boolean;
};

/**
 * Client-side env var prefixes that frameworks inline into browser bundles
 * at build time. We inject `<PREFIX>SENTRY_SPOTLIGHT` for every variant so the
 * spotlight URL reaches whichever bundler the user's app uses.
 *
 * Mirrors the prefixes the Sentry browser SDK is intended to read for
 * Spotlight configuration (see getsentry/sentry-javascript#18198). Note this
 * set differs from the DSN-detection prefixes in `src/lib/dsn/env.ts`: it adds
 * `PUBLIC_` (SvelteKit/Astro/Qwik), `VUE_APP_` (Vue CLI), and `GATSBY_`
 * (Gatsby), and omits `EXPO_PUBLIC_` (React Native has no browser bundle).
 */
export const CLIENT_SPOTLIGHT_PREFIXES = [
  "PUBLIC_", // SvelteKit, Astro, Qwik
  "NEXT_PUBLIC_", // Next.js
  "VITE_", // Vite
  "NUXT_PUBLIC_", // Nuxt
  "REACT_APP_", // Create React App
  "VUE_APP_", // Vue CLI
  "GATSBY_", // Gatsby
] as const;

/**
 * Programs whose Sentry SDKs reach a session only through SENTRY_DSN: Go,
 * Rust, and Elixir have no Spotlight support, and Ruby keeps only the host and
 * port of SENTRY_SPOTLIGHT, which loses the session path.
 */
const SESSION_DSN_PROGRAMS = new Set([
  "go",
  "cargo",
  "mix",
  "iex",
  "elixir",
  "ruby",
  "bundle",
  "rails",
  "rake",
  "rackup",
  "puma",
  "sidekiq",
  "rspec",
]);

/** Process managers that a Ruby project, one with a Gemfile, starts through. */
const RUBY_PROJECT_RUNNERS = new Set(["foreman", "overmind"]);

/** A script in the project's `bin/`, such as Rails' `bin/dev`. */
const BIN_SCRIPT_RE = /^(?:\.[\\/])?bin[\\/]/;

/**
 * The program a command starts, without its path or Windows extension. Skips
 * variables set before it and quotes around it, as in `PORT=1 "/bin/node"`.
 */
function programName(argv: readonly string[]): string {
  const command = argv.find((arg) => !/^\w+=/.test(arg)) ?? "";
  return win32
    .basename(command.replace(/^["']|["']$/g, ""))
    .toLowerCase()
    .replace(/\.(exe|cmd|bat)$/, "");
}

/**
 * Whether a session run should hand the app its DSN: the detected app takes
 * only a DSN, the program is one whose SDK does, or a Ruby project starts
 * through a process manager or a `bin/` script. Not for SDKs that reach the
 * session through SENTRY_SPOTLIGHT (Node.js, Python): they also read
 * SENTRY_DSN and would send every event twice.
 */
export function needsSessionDsn(
  args: readonly string[],
  { dsnOnlyApp = false, rubyProject = false } = {},
): boolean {
  if (dsnOnlyApp) {
    return true;
  }
  const command = args[0] ?? "";
  const program = programName(args);
  if (SESSION_DSN_PROGRAMS.has(program)) {
    return true;
  }
  return (
    rubyProject &&
    (RUBY_PROJECT_RUNNERS.has(program) || BIN_SCRIPT_RE.test(command))
  );
}

/** Dotenv files whose SENTRY_DSN an app may load over the session DSN. */
const DOTENV_FILES = [".env", ".env.local", ".env.development"];

/** Matches a `SENTRY_DSN=` line in a dotenv file. */
const DOTENV_DSN_RE = /^\s*(?:export\s+)?SENTRY_DSN\s*=/m;

/** The first dotenv file in `cwd` that sets SENTRY_DSN, if any. */
function dotenvWithDsn(cwd: string): string | undefined {
  return DOTENV_FILES.find((name) => {
    const path = join(cwd, name);
    if (!existsSync(path)) {
      return false;
    }
    try {
      return DOTENV_DSN_RE.test(readFileSync(path, "utf-8"));
    } catch (error) {
      logger.debug(`Could not read ${name}`, error);
      return false;
    }
  });
}

/** Node.js and its package managers. */
const NODE_PROGRAMS = new Set(["node", "npm", "npx", "pnpm", "yarn", "bun"]);

/**
 * Whether an app gets the placeholder DSN: one that Node.js or its package
 * manager starts, or that runs from a package.json script. It works around a
 * bug in the Node.js SDK, and a DSN can change what other SDKs send.
 */
function takesPlaceholderDsn(
  argv: readonly string[],
  commandSource: string,
): boolean {
  return (
    isPackageJsonSource(commandSource) || NODE_PROGRAMS.has(programName(argv))
  );
}

/**
 * Whether an app starts with no DSN, so it can take the placeholder. Not when
 * the user set one, in the app's environment or in a dotenv file that it
 * would override, or uses an HTTP proxy, since SDKs would send the app's
 * telemetry through it.
 *
 * A framework-prefixed DSN or one in a monorepo package counts too, although
 * the app may not use it: code such as `SENTRY_DSN || NEXT_PUBLIC_SENTRY_DSN`
 * and a package's dotenv loader would take the placeholder over the real DSN.
 */
async function hasNoDsn({
  cwd,
  env,
}: Pick<AppCommand, "cwd" | "env">): Promise<boolean> {
  return !(
    env["SENTRY_DSN"] ||
    env["http_proxy"] ||
    env["HTTP_PROXY"] ||
    detectFromEnv(env) ||
    (await detectFromAllEnvFiles(cwd)).dsns.length > 0
  );
}

/**
 * Shut down a background server, closing all connections so keep-alive
 * sockets (e.g. SSE subscribers) don't block exit.
 */
export function shutdownServer(server: Server): Promise<void> {
  return new Promise<void>((done) => {
    server.close(() => done());
    if (typeof server.closeAllConnections === "function") {
      server.closeAllConnections();
    }
  });
}

/** Parse a timeout value, ensuring it's a non-negative integer. */
export function parseTimeout(value: string): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) {
    throw new ValidationError(
      `Invalid timeout: ${value}. Must be a non-negative number.`,
      "timeout",
    );
  }
  return n;
}

/**
 * Whether the detected command originated from a package.json script.
 * Used to decide if `./node_modules/.bin` should be prepended to PATH.
 */
function isPackageJsonSource(source: string): boolean {
  return source.startsWith("package.json");
}

/**
 * A live event tail for the duration of the child process, plus the teardown
 * to run once it exits. Produced either by {@link startBackgroundServer} (we
 * own the server) or {@link attachToExistingServer} (someone else does).
 */
type EventTail = {
  url: string;
  /** Whether this run started the receiver, which then takes per-app paths. */
  ownsReceiver?: boolean;
  cleanup: () => Promise<void>;
  /**
   * Whether the tail stopped reading before the run ended, such as when it
   * could not attach, so it may have missed what arrived.
   */
  stoppedEarly?: () => boolean;
};

type EventTailOptions = {
  port: number;
  /**
   * Capture on a free port when the daemon or a server that is not a receiver
   * holds `port`. Only for the default port: a `--port` the user chose stays
   * an error.
   */
  freePortIfHeld?: boolean;
  host: string;
  activeFilters: ReadonlySet<FilterValue>;
  output: JsonOutput;
  showAttributes: boolean;
  maxEnvelopes?: number | undefined;
  /** `--allowed-origin` values, for a receiver this run starts. */
  allowedOrigins?: readonly string[] | undefined;
  /**
   * Called with each decoded envelope the receiver gets, and the app that
   * sent it when that is known: only for a receiver this run started.
   */
  onEnvelope?:
    | ((envelope: TraceLinkEnvelope, sender?: string) => void)
    | undefined;
};

/**
 * Pipe the app's output when this run reads it: to record it, or to keep
 * stdout exclusively for NDJSON when an agent requests JSON output.
 */
function childStdio(piped: boolean): StdioOptions {
  return piped ? ["inherit", "pipe", "pipe"] : "inherit";
}

/** Forward the wrapped app's console output without contaminating NDJSON. */
function forwardChildOutput(child: ChildProcess, useJson: boolean): void {
  if (!useJson) {
    return;
  }
  child.stdout?.pipe(process.stderr, { end: false });
  child.stderr?.pipe(process.stderr, { end: false });
}

/**
 * Tail events from a server this command did not start.
 *
 * Something else already owns the port — most often the Spotlight desktop
 * app's own sidecar, or a `sentry local serve` in another terminal. Without
 * this, `run` stayed completely silent for the whole session: envelopes
 * reached the other server, but nothing was ever printed here. Attaching as
 * an SSE consumer is what `sentry local serve` does in the same situation.
 */
function attachToExistingServer({
  activeFilters,
  onEnvelope,
  onProcessCommand,
  showAttributes,
  streamUrl,
  url,
  output,
  onStoppedEarly,
}: {
  activeFilters: ReadonlySet<FilterValue>;
  onEnvelope?: ((envelope: TraceLinkEnvelope) => void) | undefined;
  onProcessCommand?: ConsumeSSEOptions["onProcessCommand"];
  /** Called when the tail ends before the run, as when its session closes. */
  onStoppedEarly?: (() => void) | undefined;
  showAttributes: boolean;
  streamUrl?: string;
  url: string;
  output: JsonOutput;
}): EventTail {
  const ac = new AbortController();
  let stoppedEarly = false;
  const tail = consumeSSE({
    url,
    streamUrl,
    activeFilters,
    signal: ac.signal,
    ...output,
    showAttributes,
    onEnvelope,
    onProcessCommand,
  })
    .catch((err: unknown) => {
      if (!ac.signal.aborted) {
        logger.debug(
          `Event tail stopped: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    })
    .finally(() => {
      // The run aborts the tail when it ends; anything else stopped it early.
      stoppedEarly = !ac.signal.aborted;
      if (stoppedEarly) onStoppedEarly?.();
    });

  return {
    url,
    cleanup: async () => {
      ac.abort();
      await tail;
    },
    stoppedEarly: () => stoppedEarly,
  };
}

/**
 * Start a background dev server and subscribe to its buffer so incoming
 * envelopes are printed inline, matching the behavior of `sentry local serve`.
 */
async function startBackgroundServer({
  port,
  host,
  activeFilters,
  output,
  showAttributes,
  maxEnvelopes,
  allowedOrigins,
  onEnvelope,
}: EventTailOptions): Promise<EventTail> {
  const { useJson } = output;
  const retention = createLocalRetentionBuffer(maxEnvelopes);
  const buffer = retention.buffer;
  const app = buildApp(buffer, {
    uiActions: isLoopbackHost(host),
    retention,
    allowedOrigins,
  });
  const { server, port: boundPort } = await tryListen(app, port, host);
  const url = formatLocalServerUrl(host, boundPort);

  const replays = createReplayTracker();
  const subscriptionId = buffer.subscribe((container) => {
    try {
      if (onEnvelope) {
        const parsed = container.getParsedEnvelope();
        if (parsed) {
          onEnvelope(parsed.envelope, receiverEnvelopeSender(container));
        }
      }
      if (!tailShowsContainer(container, useJson)) {
        return;
      }
      const formatLines = useJson
        ? formatEnvelopeLinesJson(container, activeFilters, showAttributes)
        : formatEnvelopeLines(
            container,
            activeFilters,
            showAttributes,
            replays,
          );
      for (const line of formatLines) {
        writeTailLine(line, output);
      }
    } catch (err) {
      logger.debug(
        `Failed to format envelope: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  });

  return {
    url,
    ownsReceiver: true,
    cleanup: async () => {
      buffer.unsubscribe(subscriptionId);
      logger.info("Stopping background server...");
      await shutdownServer(server);
    },
  };
}

/**
 * The port a run without `--port` suggests pinning for SDKs that take only a
 * DSN: not the default, which the Local daemon may hold.
 */
const DEFAULT_LOCAL_DSN_PORT = 8970;

/**
 * How long a tail waits for the last envelopes to come back over its stream
 * before it closes.
 */
const TAIL_SETTLE_MS = 300;

/**
 * Say that this run listens on `boundPort` because `defaultPort` is taken.
 * An SDK that hard-codes the default port sends there instead, and the
 * daemon drops traffic that isn't for a session without a word, so the
 * notice says to use SENTRY_SPOTLIGHT.
 *
 * @param reason - Why the default port is taken, e.g. "is held by another process"
 */
function freePortNotice(
  defaultPort: number,
  boundPort: number,
  reason: string,
): string {
  return `Port ${defaultPort} ${reason}, so this run listens on port ${boundPort} instead. SDKs that hard-code ${defaultPort} won't reach it; make sure they read SENTRY_SPOTLIGHT.`;
}

/**
 * Get a live event tail on `host:port`, whichever way is available.
 *
 * Prefers attaching to a receiver that already holds the port so we never
 * compete with it, and probes again if the bind loses a race. Anything else on
 * the port fails with a port-in-use error, unless `freePortIfHeld` lets this
 * run capture on a free port instead.
 */
async function openEventTail({
  port,
  freePortIfHeld = false,
  host,
  activeFilters,
  output,
  showAttributes,
  maxEnvelopes,
  allowedOrigins,
  onEnvelope,
}: EventTailOptions): Promise<EventTail> {
  const url = formatLocalServerUrl(host, port);

  /**
   * Whether a receiver to attach to holds `port`, or, when `freePortIfHeld`
   * lets this run move off a held port, why it captures on a free one instead.
   */
  const probe = async (): Promise<{
    running: boolean;
    heldNotice?: (boundPort: number) => string;
  }> => {
    try {
      return { running: await isServerRunning(url) };
    } catch (err) {
      if (!(freePortIfHeld && err instanceof ValidationError)) throw err;
      if (err.field === PORT_HELD_BY_DAEMON_FIELD) {
        // The daemon's receiver only takes session traffic, and it stays up
        // while it retains sessions, so a plain run gets its own receiver.
        return {
          running: false,
          heldNotice: (bound) => {
            const notice = freePortNotice(
              port,
              bound,
              "is held by the Local daemon",
            );
            // --session can't be combined with --allowed-origin.
            return allowedOrigins?.length
              ? notice
              : `${notice} Add --session <name> to capture into the daemon instead.`;
          },
        };
      }
      if (err.field === PORT_IN_USE_FIELD) {
        // A server that is not a receiver would drop every event.
        return {
          running: false,
          heldNotice: (bound) =>
            freePortNotice(port, bound, "is held by another process"),
        };
      }
      throw err;
    }
  };

  const attach = async (): Promise<EventTail> => {
    await configureExistingRetention(url, maxEnvelopes);
    warnAllowedOriginsIgnored(allowedOrigins, url);
    return attachToExistingServer({
      activeFilters,
      onEnvelope,
      showAttributes,
      url,
      output,
    });
  };

  const start = async (
    heldNotice: ((boundPort: number) => string) | undefined,
  ): Promise<EventTail> => {
    const bg = await startBackgroundServer({
      maxEnvelopes,
      port: heldNotice ? 0 : port,
      host,
      activeFilters,
      output,
      showAttributes,
      allowedOrigins,
      onEnvelope,
    });
    if (heldNotice) {
      logger.info(heldNotice(Number(new URL(bg.url).port)));
    }
    logger.info(`Background server listening on ${bold(bg.url)}`);
    return bg;
  };

  const first = await probe();
  if (first.running) {
    logger.info(`Connected to existing server at ${bold(url)}`);
    return await attach();
  }
  if (!first.heldNotice) {
    logger.info("No server detected, starting one in the background...");
  }
  try {
    return await start(first.heldNotice);
  } catch (err) {
    if (!(err instanceof ValidationError && err.field === PORT_IN_USE_FIELD)) {
      throw err;
    }
    // Something grabbed the port between the probe and the bind. Attach only
    // if it is a receiver; anything else would drop every event.
    const second = await probe();
    if (second.running) {
      logger.warn(`Port ${port} is in use; attaching to it instead`);
      return await attach();
    }
    if (!second.heldNotice) throw err;
    return await start(second.heldNotice);
  }
}

/**
 * Augment PATH with `./node_modules/.bin` for Node project scripts.
 *
 * On Windows the variable is usually spelled `Path`, and names are
 * case-insensitive: prepend to the key the child would read and drop the
 * other spellings, so it never gets a PATH holding only `node_modules/.bin`.
 */
export function augmentPathForNode(
  env: Record<string, string | undefined>,
  cwd: string,
  platform: NodeJS.Platform = process.platform,
): Record<string, string | undefined> {
  const binDir = resolve(cwd, "node_modules", ".bin");
  if (platform !== "win32") {
    return { ...env, PATH: env["PATH"] ? `${binDir}:${env["PATH"]}` : binDir };
  }
  const key = windowsEnvKey(env, "PATH") ?? "PATH";
  const current = env[key];
  const augmented = Object.fromEntries(
    Object.entries(env).filter(([k]) => k.toUpperCase() !== "PATH"),
  );
  augmented[key] = current ? `${binDir};${current}` : binDir;
  return augmented;
}

/** The error shown when no command was given and none was detected. */
function autoDetectErrorMessage(): string {
  return [
    "No command provided and could not auto-detect a dev script.",
    `Usage: ${sentry`local run -- <command>`}`,
    "",
    "Supported auto-detection:",
    "  - process-compose.yaml (each of its processes, by name)",
    "  - artisan (Laravel: composer run dev, or php artisan serve)",
    "  - Gemfile with bin/rails (Rails: bin/dev, or bin/rails server)",
    "  - package.json (scripts: dev, develop, serve, start)",
    "  - manage.py (Django)",
    "  - a FastAPI app in app.py / main.py (uvicorn)",
    "  - a Flask app in app.py / main.py / wsgi.py (flask run)",
    "  - app.py / main.py (Python script)",
    "  - FLASK_APP in a Python project (flask run)",
    "  - Gemfile with config.ru (Rack)",
    "  - Cargo.toml with a binary target (Rust)",
    "  - go.mod (Go)",
    "  - compose.yaml / docker-compose.yml (Docker Compose)",
    "  - Makefile with a dev target, or start, serve, run, ... that starts a server",
    "",
    "Python commands use the project's .venv or venv interpreter when present.",
  ].join("\n");
}

/**
 * Build the env vars for the child process.
 *
 * @param own - The process's own vars, over the CLI's
 */
function buildChildEnv(
  spotlightUrl: string,
  commandSource: string,
  cwd: string,
  own: Record<string, string> = {},
): Record<string, string | undefined> {
  const clientSpotlightVars = Object.fromEntries(
    CLIENT_SPOTLIGHT_PREFIXES.map((prefix) => [
      `${prefix}SENTRY_SPOTLIGHT`,
      spotlightUrl,
    ]),
  );
  let env: Record<string, string | undefined> = {
    ...process.env,
    ...own,
    ...clientSpotlightVars,
    SENTRY_SPOTLIGHT: spotlightUrl,
    SENTRY_TRACES_SAMPLE_RATE:
      own["SENTRY_TRACES_SAMPLE_RATE"] ??
      process.env["SENTRY_TRACES_SAMPLE_RATE"] ??
      "1",
    SENTRY_RELEASE:
      own["SENTRY_RELEASE"] ??
      process.env["SENTRY_RELEASE"] ??
      "sentry-cli-local",
  };
  // OpenTelemetry exporters append `/v1/traces` and `/v1/logs` to the
  // endpoint. Local serves OTLP over HTTP only, so the protocol goes with
  // the endpoint; an app's own collector setup stays untouched.
  if (env["OTEL_EXPORTER_OTLP_ENDPOINT"] === undefined) {
    env["OTEL_EXPORTER_OTLP_ENDPOINT"] = spotlightUrl;
    env["OTEL_EXPORTER_OTLP_PROTOCOL"] ??= "http/protobuf";
  }
  if (isPackageJsonSource(commandSource)) {
    env = augmentPathForNode(env, cwd);
  }
  return env;
}

/** Whitespace, which a quoted shell command has and a lone argument rarely does. */
const WHITESPACE_RE = /\s/;

/**
 * The shell commands of a run that starts several apps, concurrently-style:
 * two or more arguments that each hold a space, such as
 * `'npm run dev' 'python manage.py runserver'`, named by position. Anything
 * else is one command's argv, as before.
 */
export function splitAppCommands(
  args: readonly string[],
): NamedCommand[] | undefined {
  return args.length > 1 && args.every((arg) => WHITESPACE_RE.test(arg.trim()))
    ? args.map((command, index) => ({ name: String(index + 1), command }))
    : undefined;
}

/** What a run starts: named shell commands, or else one command's argv. */
type ResolvedCommands = {
  args: string[];
  commandSource: string;
  dsnOnlyApp: boolean;
  shellCommands?: readonly NamedCommand[] | undefined;
};

/** Take the commands from --app or after --, or else detect them in `cwd`. */
async function resolveCommands(
  apps: readonly NamedCommand[],
  stripped: string[],
  { cwd, verify }: { cwd: string; verify: boolean },
): Promise<ResolvedCommands> {
  const given = { args: stripped, commandSource: "", dsnOnlyApp: false };
  if (apps.length > 0) {
    if (stripped.length > 0) {
      throw new ValidationError(
        "Pass commands with --app or after --, not both.",
        "app",
      );
    }
    return { ...given, shellCommands: checkAppNames(apps) };
  }
  if (stripped.length > 0) {
    return { ...given, shellCommands: splitAppCommands(stripped) };
  }
  // Before the project's other markers: the file says what to start.
  const file = await readProcessCompose(cwd);
  if (file) {
    const names = file.processes.map(({ name }) => name).join(", ");
    const skipped =
      file.skipped.length > 0
        ? ` (not started: ${file.skipped.join(", ")})`
        : "";
    logger.info(`Detected ${file.filename}: ${names}${skipped}`);
    for (const warning of file.warnings) {
      logger.warn(warning);
    }
    return { ...given, shellCommands: file.processes };
  }
  const detected = await detectDevCommand(cwd);
  if (!detected) {
    throw new ValidationError(autoDetectErrorMessage(), "command.missing");
  }
  // --verify wants a trace across several processes, but only the first
  // telemetry of one, so there make starts them all, as `make dev` would.
  if (detected.makeTargets && !verify) {
    const processes = detected.makeTargets.map((name) => ({
      name,
      command: `make ${name}`,
      endsRun: "never" as const,
    }));
    logger.info(
      `Detected ${detected.source}: ${processes.map(({ command }) => command).join(", ")}`,
    );
    return { ...given, shellCommands: processes };
  }
  logger.info(`Detected ${detected.source}: ${detected.args.join(" ")}`);
  if (detected.hint) {
    logger.warn(detected.hint);
  }
  return {
    args: detected.args,
    commandSource: detected.source,
    dsnOnlyApp: detected.dsnOnly === true,
  };
}

export const runCommand = buildCommand({
  docs: {
    brief: "Run a command with the local dev server enabled",
    fullDescription:
      "Run a command with the SENTRY_SPOTLIGHT environment variable set\n" +
      "to the local server's URL.\n\n" +
      "If no server is already listening on the port, one is started\n" +
      "automatically and shut down when the child process exits.\n\n" +
      "The child process inherits all current env vars plus\n" +
      "SENTRY_SPOTLIGHT, the same URL under framework client prefixes\n" +
      "(NEXT_PUBLIC_, VITE_, etc.), and SENTRY_TRACES_SAMPLE_RATE=1. A\n" +
      "Node.js app with no SENTRY_DSN also gets a placeholder one that sends\n" +
      "nothing anywhere, so its traces link to the services it calls.\n" +
      "Unless OTEL_EXPORTER_OTLP_ENDPOINT is set, it also gets that URL as\n" +
      "OTEL_EXPORTER_OTLP_ENDPOINT, and OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf\n" +
      "unless that is set, so OpenTelemetry exporters send traces and logs\n" +
      "over OTLP/HTTP. Local takes protobuf and JSON, not gRPC or metrics.\n\n" +
      "What your SDK needs:\n" +
      "  - Node.js, Python, and Ruby servers read SENTRY_SPOTLIGHT on their own.\n" +
      "  - PHP needs 'spotlight' => getenv('SENTRY_SPOTLIGHT') in its options.\n" +
      "  - Go, Rust, Deno, and Elixir have no Spotlight support. Without\n" +
      "    --session, set SENTRY_DSN=http://key@localhost:<port>/0 and pin\n" +
      "    that --port.\n" +
      "  - With --session, Go, Rust, Elixir, and Ruby commands and detected\n" +
      "    apps, and bin/ scripts or foreman in a project with a Gemfile, get\n" +
      "    the session's DSN as SENTRY_DSN unless it is already set. Other\n" +
      "    commands, such as compiled binaries, can take the dsn from\n" +
      "    'local session view <session> --json'.\n" +
      "  - Browser SDKs ignore the prefixed variables. Add\n" +
      "    spotlightBrowserIntegration({ sidecarUrl: <the variable> }).\n" +
      "  - Cloudflare Workers (wrangler dev) need\n" +
      "    tunnel: env.SENTRY_SPOTLIGHT and a DSN (a placeholder works).\n" +
      "  - Without a DSN, browser replays are dropped and browser-to-server\n" +
      "    traces do not link. Python also drops logs buffered at exit.\n" +
      "  - The Next.js edge runtime sends no messages or logs here; its\n" +
      "    errors still arrive through the Node.js server.\n" +
      "Full setup for each SDK:\n" +
      "https://cli.sentry.dev/commands/local/#sdk-setup\n\n" +
      "Each line the app writes to stdout or stderr also becomes a log (info\n" +
      "for stdout, error for stderr) in the viewer and the JSON tail, as in\n" +
      "spotlight run, and the terminal still shows it. Once a log the app\n" +
      "sends itself repeats one of its lines, the run stops recording them:\n" +
      "the app already logs to Sentry. That needs a receiver this run\n" +
      "started; in a session or an existing receiver, such lines show twice.\n" +
      "The app's output goes through a pipe, so the app loses its terminal;\n" +
      "the run sets PYTHONUNBUFFERED=1 and, on a terminal, FORCE_COLOR=1\n" +
      "unless they are set. Pass --no-capture-output to leave the app its\n" +
      "terminal.\n\n" +
      "Pass --app once per app, such as --app web='npm run dev'\n" +
      "--app api='python manage.py runserver', to start named apps together\n" +
      "through the shell. Several quoted commands after -- start together too,\n" +
      "named by position (1, 2, ...). With --session, 'sentry local session\n" +
      "restart' restarts them all, or the ones it names. The run ends when a\n" +
      "process exits on its own and stops the others; a restarted process\n" +
      "that exits ends it only when no other process is left.\n\n" +
      "With no command, the run starts each process of the project's\n" +
      "process-compose.yaml, if it has one, in the order its depends_on and\n" +
      "readiness_probe give, and ends when all have exited.\n" +
      "Otherwise it detects one dev command.\n\n" +
      "Use --detach to leave the run in the background and get the prompt\n" +
      "back once its processes have started, or --wait to get it back once\n" +
      "they are ready: each runs and passes its readiness_probe, if it has\n" +
      "one, or has exited with success. Both run in a session, named after\n" +
      "the directory without --session. 'sentry local session close' stops\n" +
      "the run, and 'sentry local log list' shows its output.\n\n" +
      "Use --json to stream versioned JSON records to stdout for agents,\n" +
      "one per line when piped. The app's output then reaches no terminal:\n" +
      "each line is a log record. Use -A <origin> to let a browser app on a\n" +
      "custom dev origin, such as https://myapp.local, send to the server.\n" +
      "Use --open to launch the Sentry Local UI.",
    examples: [
      {
        description: "Run a Node.js dev server with the local server enabled",
        run: "local run -- npm run dev",
      },
      {
        description: "Run a Django dev server with the local server enabled",
        run: "local run -- python manage.py runserver",
      },
      {
        description:
          "Capture into a daemon session, inspect it after the app exits, then clean up",
        run: [
          "local run --session web -- npm run dev",
          "local session list --json",
          "local session view web --json",
          "local session retention web --max-envelopes 2000",
          "local event list web --json",
          "local event view web <event-id> --json",
          "local envelope list web --json",
          "local envelope view web <envelope-id> --json",
          "local session reset web",
          "local session close web",
          "local daemon status",
          "local daemon stop",
        ],
      },
      {
        description:
          "Start two services and check that a trace crosses them (send a request that does while it waits)",
        run: "local run --verify --timeout 120 --app web='npm run dev' --app api='python manage.py runserver'",
      },
      {
        description:
          "Name two services in a session, then restart one after a fix",
        run: [
          "local run --session app --app api='python manage.py runserver' --app web='npm run dev'",
          "local session restart app api",
        ],
      },
      {
        description:
          "Start the project's processes in the background, wait until they are ready, then read their logs and stop them",
        run: [
          "local run --wait --timeout 60 --session app",
          "local log list app",
          "local session close app",
        ],
      },
      {
        description: "Run your app and open the Sentry Local UI",
        run: "local run --open -- npm run dev",
      },
      {
        description: "Let a browser app on a custom dev origin send events",
        run: "local run -A https://myapp.local -- npm run dev",
      },
      {
        description:
          "Stream agent-relevant JSON records without SDK housekeeping envelopes",
        run: "local run --json -f error -f transaction -f log -f ai -- npm run dev",
      },
    ],
  },
  output: {
    ...LOCAL_TAIL_OUTPUT,
    human: (record: LocalObservation) =>
      record.type === DETACHED_RUN_TYPE ? formatLocalProcessList(record) : "",
  },
  parameters: {
    positional: {
      kind: "array",
      parameter: {
        brief: "Command to run, or several quoted commands to start together",
        parse: parseText,
        placeholder: "command",
      },
    },
    flags: {
      port: {
        kind: "parsed",
        parse: textParser(parsePort),
        brief: `Port for the local server (default: ${DEFAULT_PORT})`,
        optional: true,
      },
      host: {
        kind: "parsed",
        parse: parseBindHost,
        brief: "Hostname for the local server",
        default: "localhost",
      },
      filter: {
        kind: "parsed",
        parse: choiceParser(FILTER_VALUES, parseFilter),
        brief:
          "Only show items of this type (repeatable: error, transaction, log, ai)",
        variadic: true,
        optional: true,
      },
      verify: {
        kind: "boolean",
        brief:
          "Wait for the app's first event (of the --filter types, if set), or, with several commands or --session, for a trace that links two services, then exit",
        default: false,
      },
      timeout: {
        kind: "parsed",
        parse: textParser(parseTimeout),
        brief:
          "Stop the child after N seconds and exit 124 (0 = no timeout; defaults to 30 s in --verify mode, which exits 64). With --detach or --wait, stop waiting and leave the run going",
        default: "0",
      },
      format: LOCAL_FORMAT_FLAG,
      attributes: {
        kind: "boolean",
        brief:
          "Also show SDK attributes, under each transaction, span and log or in JSON",
        default: false,
      },
      open: {
        kind: "boolean",
        brief: "Open Sentry Local UI in the browser",
        default: false,
      },
      "max-envelopes": OPTIONAL_MAX_ENVELOPES_FLAG,
      "capture-output": {
        kind: "boolean",
        brief:
          "Record the app's stdout and stderr as logs; --no-capture-output leaves the app its terminal",
        default: true,
      },
      "allowed-origin": ALLOWED_ORIGIN_FLAG,
      app: {
        kind: "parsed",
        parse: textParser(parseAppFlag),
        placeholder: "name=command",
        brief:
          "Start a named app through the shell, as in --app web='npm run dev' (repeatable)",
        variadic: true,
        optional: true,
      },
      session: {
        kind: "parsed",
        parse: parseText,
        brief:
          "Capture into the open daemon session with this label, or create one",
        optional: true,
      },
      detach: {
        kind: "boolean",
        brief:
          "Leave the run in the background once its processes have started",
        default: false,
      },
      // oxlint-disable-next-line sentry-cli/use-shared-upload-flags -- waits for the app's processes, not for an upload
      wait: {
        kind: "boolean",
        brief:
          "Like --detach, but return only once every process is ready, by its readiness_probe if it has one",
        default: false,
      },
    },
    aliases: {
      p: "port",
      f: "filter",
      V: "verify",
      t: "timeout",
      F: "format",
      a: "attributes",
      o: "open",
      A: "allowed-origin",
      d: "detach",
      w: "wait",
    },
  },
  auth: false,
  streams: true,
  async *func(this: SentryContext, flags: RunFlags, ...rawArgs: string[]) {
    // `-F json` is the hidden spelling of `--json` from before it existed.
    if (flags.format === "json") {
      flags.json = true;
    }
    if (flags.open && flags.verify) {
      throw new ValidationError("--open cannot be used with --verify.", "open");
    }
    // Set in the background process that `--detach` starts.
    const inBackground = takeDetachedMarker();
    const detach = flags.detach || flags.wait;
    if (detach) {
      validateDetach(flags);
    }
    validateAllowedOriginsScope(
      flags["allowed-origin"],
      detach ? "" : flags.session,
    );
    validateOpenHost(flags.open, flags.host);
    validateSessionHost(flags.session, flags.host);

    const stripped = rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs;
    const { args, commandSource, dsnOnlyApp, shellCommands } =
      await resolveCommands(flags.app ?? [], stripped, {
        cwd: this.cwd,
        verify: flags.verify,
      });
    if (detach) {
      const { interrupted, session, processes } = await startDetachedRun({
        apps: flags.app ?? [],
        command: stripped,
        expected: shellCommands ?? [{ name: SINGLE_COMMAND_NAME }],
        label: flags.session || basename(this.cwd) || "local",
        cwd: this.cwd,
        host: flags.host,
        port: flags.port,
        maxEnvelopes: flags["max-envelopes"],
        wait: flags.wait,
        timeoutS: flags.timeout,
      });
      if (interrupted) {
        this.process.exitCode = signalExitCode(interrupted);
        return;
      }
      yield new CommandOutput<LocalObservation>({
        schema_version: LOCAL_EVENT_SCHEMA_VERSION,
        type: DETACHED_RUN_TYPE,
        session: { id: session.id, label: session.label },
        processes,
      });
      const reference = commandArg(session.label);
      logger.info(
        `Running in the background in session ${bold(session.label)}. Read its logs with ${sentry`local log list ${reference}`} and stop it with ${sentry`local session close ${reference}`}.`,
      );
      printLocalViewerHint(session.streamUrl, flags.json);
      await openLocalUiIfRequested(flags.open, session.streamUrl);
      return;
    }
    // One app, such as one --app, verifies by its first telemetry;
    // only several apps can link a trace across services.
    const single = shellCommands?.length === 1 ? shellCommands[0] : undefined;
    if (
      flags.verify &&
      flags.session === undefined &&
      (!shellCommands || single)
    ) {
      yield* runWithVerify(
        single ? [single.command] : args,
        flags,
        single?.cwd ?? this.cwd,
        commandSource,
        single,
      );
      return;
    }

    const port = flags.port ?? DEFAULT_PORT;
    let url = formatLocalServerUrl(flags.host, port);
    let daemonSession: LocalDaemonSession | undefined;
    let daemonSessionId: string | undefined;
    let daemonIngestUrl: string | undefined;
    let daemonStreamUrl: string | undefined;

    const useJson = flags.json;
    const records = createRecordStream<LocalObservation>();
    const output: JsonOutput = { useJson, onRecord: records.push };
    const activeFilters = new Set(flags.filter);
    // With --verify, a run of several apps, or a session run, waits for a
    // trace that links two services, then stops the apps. Only what arrives
    // from now on counts, not what an existing receiver or session replays.
    const runStart = Date.now();
    const traceLinks = flags.verify
      ? createTraceLinkTracker({ since: runStart })
      : undefined;
    const arrivals = createArrivalTracker(runStart);
    const verifyState: {
      link?: TraceLink | undefined;
      stop?: () => void;
    } = {};
    // A run inside a capturing run leaves the output to the outer one.
    // A background run has no terminal, so nothing else shows its output.
    const captureOutput =
      flags["capture-output"] && (inBackground || !insideOutputCapture());
    // By sender, for the apps whose ingest path tells them apart.
    const captures = new Map<string, OutputCapture>();
    const onEnvelope = (envelope: TraceLinkEnvelope, sender?: string) => {
      if (sender !== undefined) {
        captures.get(sender)?.observe(envelope);
      }
      if (!arrivals.telemetry) {
        arrivals.add(envelope);
      }
      if (!traceLinks || verifyState.link) {
        return;
      }
      verifyState.link = traceLinks.add(envelope);
      if (verifyState.link) {
        verifyState.stop?.();
      }
    };
    const timeout =
      flags.verify && flags.timeout === 0
        ? DEFAULT_VERIFY_TIMEOUT_S
        : flags.timeout;
    // Gives back the run's lease. With discardIfEmpty, an empty session that
    // this run created is removed instead of retained. A failure here must not
    // hide why the run stopped; the daemon also drops the lease when the
    // run's stream closes.
    const releaseSession = async (discardIfEmpty: boolean) => {
      if (!daemonSession) {
        return;
      }
      try {
        await releaseLocalDaemonSession(daemonSession, { discardIfEmpty });
      } catch (error) {
        logger.debug("Could not release the Local session", error);
      }
    };
    // `local session restart` reaches this run through its session stream;
    // the run fills this in once its processes exist.
    const processControl: {
      restart?: (name: string) => void;
      stop?: () => void;
    } = {};
    const tail = flags.session
      ? await (async () => {
          const session = await createLocalDaemonSession({
            maxEnvelopes: flags["max-envelopes"],
            cwd: this.cwd,
            host: flags.host,
            label: flags.session || basename(this.cwd),
            port: flags.port,
            reuse: true,
          });
          if (session.reused) {
            logger.info(
              `Joining open session ${bold(session.label)} (${session.id})`,
            );
          }
          warnMaxEnvelopesIgnoredOnJoin(session, flags["max-envelopes"]);
          daemonSession = session;
          daemonSessionId = session.id;
          daemonIngestUrl = session.ingestUrl;
          daemonStreamUrl = session.streamUrl;
          try {
            return attachToExistingServer({
              activeFilters,
              onEnvelope,
              onProcessCommand: (command) =>
                processControl.restart?.(command.name),
              // Closing the session is how a user stops a background run, and
              // without the daemon nothing could reach it any more.
              onStoppedEarly: inBackground
                ? () => processControl.stop?.()
                : undefined,
              showAttributes: flags.attributes,
              streamUrl: leasedStreamUrl(session),
              url: new URL(session.streamUrl).origin,
              output,
            });
          } catch (err) {
            await releaseSession(true);
            throw err;
          }
        })()
      : await openEventTail({
          maxEnvelopes: flags["max-envelopes"],
          port,
          freePortIfHeld: flags.port === undefined,
          host: flags.host,
          activeFilters,
          output,
          showAttributes: flags.attributes,
          allowedOrigins: flags["allowed-origin"],
          onEnvelope,
        });
    let apps: AppCommand[];
    let spotlightUrl: string;
    // For the notice when nothing arrives: whether an app likely reads only
    // SENTRY_DSN and got none, whether the user set one, and whether the app
    // is a Worker.
    let needsDsn = false;
    let userDsn = false;
    let worker = false;
    // Whether the daemon takes this run's process states, for restarts.
    let reportsProcesses = false;
    const runPid = inBackground ? process.pid : undefined;
    try {
      url = tail.url;
      const viewerStreamUrl = daemonStreamUrl ?? url;
      printLocalViewerHint(viewerStreamUrl, useJson);

      await openLocalUiIfRequested(flags.open, viewerStreamUrl);

      spotlightUrl = daemonIngestUrl ?? `${url}/stream`;
      // Each app gets its own ingest URL. In a session it names the process
      // for `local log list`. Here it lets a log an app sends stop the capture
      // of its output and no other app's, so captured lines don't take it. An
      // existing receiver may be too old for it, so there the sender stays
      // unknown.
      const urlsFor = (name: string) => {
        if (daemonSession) {
          const { ingestUrl, dsn } = processSessionUrls(daemonSession, name);
          return { ingestUrl, captureUrl: ingestUrl, dsn };
        }
        return {
          ingestUrl:
            captureOutput && tail.ownsReceiver
              ? `${url}${appIngestPath(name)}`
              : spotlightUrl,
          captureUrl: spotlightUrl,
          dsn: undefined,
        };
      };
      const named: readonly NamedCommand[] = shellCommands ?? [
        { name: SINGLE_COMMAND_NAME, command: args.join(" ") },
      ];
      // The daemon learns the run's processes, so `local session restart`
      // can find them. A daemon from before that command refuses this.
      const reported = daemonSession
        ? await reportLocalDaemonProcesses(
            daemonSession,
            named.map(({ name, command }) => ({
              name,
              command,
              state: "starting",
              restarts: 0,
              runPid,
            })),
          ).catch((error: unknown) => {
            logger.debug(
              "Could not report processes to the Local daemon",
              error,
            );
            return "unavailable" as const;
          })
        : undefined;
      if (inBackground && reported !== "reported") {
        throw new CliError(
          `The Local daemon doesn't take this run's processes, so it can't run in the background. Restart the daemon with ${sentry`local daemon restart`}; that ends its open sessions.`,
        );
      }
      if (reported === "unsupported") {
        logger.warn(
          `The running Local daemon is older than this CLI, so ${sentry`local session restart`} can't reach this run. Restart it with ${sentry`local daemon restart`}; that ends its open sessions.`,
        );
      }
      reportsProcesses = reported === "reported";
      const envFor = (ingestUrl: string, own?: Record<string, string>) => {
        const env = buildChildEnv(ingestUrl, commandSource, this.cwd, own);
        return captureOutput
          ? {
              ...env,
              // In JSON mode the app's output reaches no terminal.
              ...outputCaptureEnv(env, !useJson && isatty(1)),
            }
          : env;
      };
      const dsnFiles = new Set<string>();
      // Only when the app reaches sessions no other way and the user set no
      // DSN, other than in a dotenv file.
      const sessionDsnFor = (
        argv: string[],
        dsn: string | undefined,
        env: Record<string, string | undefined>,
        { cwd = this.cwd, dsnFile }: Partial<NamedCommand> = {},
      ) =>
        dsn &&
        (dsnFile || !env["SENTRY_DSN"]) &&
        needsSessionDsn(argv, {
          dsnOnlyApp,
          rubyProject: existsSync(join(cwd, "Gemfile")),
        })
          ? dsn
          : undefined;
      if (shellCommands) {
        apps = shellCommands.map((named) => {
          const { command, cwd } = named;
          const { ingestUrl, captureUrl, dsn } = urlsFor(named.name);
          const env = envFor(ingestUrl, named.env);
          const childDsn = sessionDsnFor(
            command.trim().split(/\s+/),
            dsn,
            env,
            named,
          );
          if (childDsn && named.dsnFile) {
            dsnFiles.add(named.dsnFile);
          }
          return {
            name: named.name,
            args: [command],
            shell: named.shell ?? true,
            cwd: cwd ?? this.cwd,
            env: childDsn ? { ...env, SENTRY_DSN: childDsn } : env,
            captureUrl,
            childDsn,
            endsRun: named.endsRun ?? "always",
            named,
          };
        });
      } else {
        const { ingestUrl, captureUrl, dsn } = urlsFor(SINGLE_COMMAND_NAME);
        const wrangler = await injectWranglerSpotlightBinding(
          args,
          ingestUrl,
          this.cwd,
        );
        if (wrangler.injected) {
          logger.info(wranglerInjectedMessage());
          worker = true;
        }
        const env = envFor(ingestUrl);
        const childDsn = sessionDsnFor(args, dsn, env);
        apps = [
          {
            name: SINGLE_COMMAND_NAME,
            args: wrangler.args,
            shell: false,
            cwd: this.cwd,
            env: childDsn ? { ...env, SENTRY_DSN: childDsn } : env,
            captureUrl,
            childDsn,
            endsRun: "always",
          },
        ];
      }
      for (const app of apps) {
        const after = app.named?.dependsOn?.map(({ name }) => name) ?? [];
        logger.info(
          shellCommands
            ? `Starting ${bold(app.name)}${after.length > 0 ? ` after ${after.join(", ")}` : ""}: ${app.args.join(" ")}`
            : `Starting: ${bold(app.args.join(" "))}`,
        );
      }
      const argvOf = (app: AppCommand) =>
        app.shell ? (app.args[0] ?? "").trim().split(/\s+/) : app.args;
      needsDsn = apps.some(
        (app) => !app.childDsn && likelyDsnOnly(argvOf(app)),
      );
      userDsn = apps.some((app) => app.env["SENTRY_DSN"] && !app.childDsn);
      const takesPlaceholder = await Promise.all(
        apps.map(
          async (app) =>
            takesPlaceholderDsn(argvOf(app), commandSource) &&
            (await hasNoDsn(app)),
        ),
      );
      const placeholderDsn =
        takesPlaceholder.includes(true) && (await startPlaceholderDsn());
      if (placeholderDsn) {
        for (const [index, app] of apps.entries()) {
          if (takesPlaceholder[index]) {
            app.env = { ...app.env, SENTRY_DSN: placeholderDsn };
          }
        }
      }
      const anyDsn = apps.some((app) => app.childDsn);
      const projectDotenv = anyDsn ? dotenvWithDsn(this.cwd) : undefined;
      if (projectDotenv) {
        dsnFiles.add(projectDotenv);
      }
      for (const dotenv of dsnFiles) {
        logger.warn(
          `${dotenv} also sets SENTRY_DSN. Dotenv loaders that keep existing variables will use the session DSN instead.`,
        );
      }
      logger.info(
        daemonSessionId
          ? `${anyDsn ? "SENTRY_SPOTLIGHT and SENTRY_DSN" : "SENTRY_SPOTLIGHT"} configured for session ${daemonSessionId}. Use ${sentry`local session view ${daemonSessionId} --json`} for its URL and DSN.`
          : `SENTRY_SPOTLIGHT=${spotlightUrl}`,
      );
    } catch (err) {
      await tail.cleanup();
      await releaseSession(true);
      throw err;
    }

    // A shell command's app runs under the shell, which passes no signal on,
    // and several apps can't all hold the terminal's foreground, so each gets
    // its own group to stop, also on a terminal.
    const ownGroup = shellCommands
      ? process.platform !== "win32"
      : startsOwnProcessGroup();
    const piped = useJson || captureOutput;
    // Where `stdio: "inherit"` would have sent the app's output, or nowhere
    // when --json records it as logs instead. Several processes get their
    // names before each line, as foreman shows them, but only when this run
    // reads their output anyway: --no-capture-output leaves each app its
    // terminal.
    const nameWidth = Math.max(...apps.map(({ name }) => name.length));
    const outputFor = (
      name: string,
      index: number,
    ): ProcessOutput | undefined => {
      if (!piped || inBackground || (useJson && captureOutput)) {
        return;
      }
      // oxlint-disable-next-line sentry-cli/no-process-stdout-in-commands -- the app's own stdout, passed through
      const stdout = useJson ? process.stderr : process.stdout;
      if (apps.length === 1) {
        return { stdout, stderr: process.stderr };
      }
      const color = PREFIX_COLORS[index % PREFIX_COLORS.length] ?? cyan;
      const prefix = `${color(name.padEnd(nameWidth))} | `;
      return {
        stdout: prefixLines(stdout, prefix),
        stderr: prefixLines(process.stderr, prefix),
      };
    };
    const procs: RunProcess[] = apps.map((app, index) => ({
      app,
      state: "starting",
      restarts: 0,
      output: outputFor(app.name, index),
      capture: captureOutput
        ? createOutputCapture({
            ingestUrl: app.captureUrl,
            commandLine: app.args.join(" "),
            name: app.name,
          })
        : undefined,
    }));
    for (const { app, capture } of procs) {
      if (capture) {
        captures.set(app.name, capture);
      }
    }

    // Set once the run ends; a process that exits after that is being
    // stopped with the rest.
    let ended = false;
    // Why the run is stopping its processes, if it is.
    const interruptState = {
      interrupted: false,
      timedOut: false,
      verified: false,
    };
    let endRun: (outcome: ChildExit | Error) => void = () => {};
    const runEnded = new Promise<ChildExit>((done, fail) => {
      endRun = (outcome) => {
        if (ended) {
          return;
        }
        ended = true;
        if (outcome instanceof Error) {
          fail(outcome);
        } else {
          done(outcome);
        }
      };
    });
    // An app that never started leaves no telemetry worth keeping.
    let spawnFailed = false;

    // Reports go out in order, so the daemon ends with the latest state.
    let reporting = Promise.resolve();
    const reportProcesses = () => {
      if (!(reportsProcesses && daemonSession) || ended) {
        return;
      }
      const session = daemonSession;
      const snapshot = procs.map((proc) => ({
        ...describeProcess(proc),
        runPid,
      }));
      reporting = reporting
        .then(async () => {
          await reportLocalDaemonProcesses(session, snapshot);
        })
        .catch((error: unknown) =>
          logger.debug("Could not report processes to the Local daemon", error),
        );
    };

    // The run ends when a process exits on its own, as foreman's does, unless
    // its process-compose file keeps the others going. A process that `local
    // session restart` started is the user's to bring back, so its exit ends
    // the run only when no other process is left, or when the run is stopping
    // them all anyway.
    const onExit = (proc: RunProcess, child: ChildProcess, exit: ChildExit) => {
      if (proc.child !== child || proc.state !== "running") {
        return;
      }
      proc.state = "exited";
      proc.exit = exit;
      proc.stopProbe?.();
      reportProcesses();
      const { endsRun, name } = proc.app;
      const failed = processFailed(proc);
      if (
        (proc.restarts === 0 &&
          (endsRun === "always" || (endsRun === "failure" && failed))) ||
        interruptState.interrupted ||
        interruptState.timedOut ||
        interruptState.verified
      ) {
        endRun(failed ? exit : CLEAN_EXIT);
        return;
      }
      if (!ended && (failed || proc.restarts > 0) && !allExited()) {
        const restartHint = daemonSession
          ? ` Restart it with ${sentry`local session restart ${commandArg(daemonSession.label)} ${commandArg(name)}`}.`
          : "";
        logger.warn(
          `${bold(name)} exited with code ${exit.signal ? signalExitCode(exit.signal) : exit.code}.${restartHint}`,
        );
      }
      startDue();
      if (allExited()) {
        // A failure that the run went on after still counts at its end.
        // `--app` processes never outlive one, so the last exit counts.
        endRun(endsRun === "always" ? exit : endOfAll(procs));
      }
    };
    const onError = (proc: RunProcess, child: ChildProcess, err: Error) => {
      logger.debug(`Child process error: ${err.message}`);
      if (proc.child !== child || proc.state !== "running") {
        return;
      }
      proc.state = "exited";
      proc.stopProbe?.();
      reportProcesses();
      const error = appSpawnError(proc.app, err);
      if (proc.restarts === 0) {
        spawnFailed = true;
        endRun(error);
        return;
      }
      if (!allExited()) {
        logger.warn(error.message);
      }
      startDue();
      if (allExited()) {
        endRun(error);
      }
    };

    const start = (proc: RunProcess) => {
      const { app } = proc;
      const options = {
        cwd: app.cwd,
        env: app.env,
        stdio: childStdio(piped),
        detached: ownGroup,
      };
      const [cmd = "", ...cmdArgs] = app.args;
      // A shell command runs through the platform shell (`sh -c`, or
      // `cmd.exe /c` on Windows, which also finds `.cmd` files).
      let child: ChildProcess;
      try {
        child = app.shell
          ? spawn(cmd, [], { ...options, shell: app.shell })
          : spawnUserCommand(cmd, cmdArgs, {
              ...options,
              resolveCwd: app.cwd,
            });
      } catch (err) {
        throw appSpawnError(app, err);
      }
      proc.child = child;
      proc.forwarder = interruptForwarder(child, ownGroup);
      proc.state = "running";
      proc.startedAt = Date.now();
      proc.exit = undefined;
      if (proc.capture) {
        proc.capture.attach(child, proc.output);
      } else if (proc.output) {
        child.stdout?.pipe(proc.output.stdout, { end: false });
        child.stderr?.pipe(proc.output.stderr, { end: false });
      }
      child.on("close", (code, signal) =>
        onExit(proc, child, { code, signal }),
      );
      child.on("error", (err) => onError(proc, child, err));
      reportProcesses();
      startReadinessProbe(proc, child);
    };

    const startReadinessProbe = (proc: RunProcess, child: ChildProcess) => {
      const { name, named, env, shell } = proc.app;
      const probe = named?.readinessProbe;
      proc.ready = false;
      if (!probe) {
        return;
      }
      proc.stopProbe = startProbe(probe, {
        env,
        shell,
        onCheck: (failure) => {
          if (failure === undefined && !proc.ready) {
            logger.info(`${bold(name)} is ready`);
          }
          if (proc.ready !== (failure === undefined)) {
            proc.ready = failure === undefined;
            reportProcesses();
          }
          startDue();
        },
        onGiveUp: (failure) => {
          if (stopping()) {
            return;
          }
          const waited = Math.round(
            (Date.now() - (proc.startedAt ?? Date.now())) / 1000,
          );
          logger.warn(
            `Stopping ${bold(name)} after ${waited}s: its readiness_probe failed ${probe.failureThreshold} times in a row (${failure}). If it needs more time, raise failure_threshold or initial_delay_seconds.`,
          );
          void gracefulKill(child, ownGroup);
        },
      });
    };

    const allExited = () => procs.every((p) => p.state === "exited");
    const stopping = () =>
      ended ||
      interruptState.interrupted ||
      interruptState.timedOut ||
      interruptState.verified;

    // Start each process that has all it depends on, and give up on one that
    // never will. Either can decide for others, so go on until nothing changes.
    const startDue = () => {
      const byName = new Map(procs.map((proc) => [proc.app.name, proc]));
      const stateOf = (name: string): DependencyState => {
        const dependency = byName.get(name);
        return dependency
          ? dependencyState(dependency)
          : { started: false, ready: false, ended: true, succeeded: false };
      };
      let changed = true;
      while (changed) {
        changed = false;
        for (const proc of procs) {
          const { name, named } = proc.app;
          const dependsOn = named?.dependsOn ?? [];
          const status =
            proc.state === "starting" && !stopping()
              ? dependencyStatus(dependsOn, stateOf)
              : "waiting";
          if (status === "waiting") {
            continue;
          }
          changed = true;
          if (status !== "met") {
            const { name: dependency, condition } = status.failed;
            proc.state = "exited";
            reportProcesses();
            logger.warn(
              `${bold(name)} won't start: ${dependency} ${DEPENDENCY_FAILURES[condition]}.`,
            );
            continue;
          }
          if (dependsOn.length > 0) {
            logger.info(`Starting ${bold(name)}`);
          }
          try {
            start(proc);
          } catch (err) {
            proc.state = "exited";
            spawnFailed = true;
            endRun(err instanceof Error ? err : new Error(String(err)));
            return;
          }
        }
      }
    };

    // Stop one process and start its command again, with the same env,
    // without ending the run.
    const restart = async (proc: RunProcess) => {
      // One that still waits to start does so once it can.
      if (ended || proc.state === "restarting" || proc.state === "starting") {
        return;
      }
      proc.stopProbe?.();
      proc.ready = false;
      proc.state = "restarting";
      reportProcesses();
      logger.info(`Restarting ${bold(proc.app.name)}…`);
      if (proc.child) {
        await gracefulKill(proc.child, ownGroup);
      }
      proc.forwarder?.dispose();
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- the run can end while the stop is awaited; TS keeps the earlier narrowing
      if (ended) {
        return;
      }
      // A Ctrl-C, --timeout, or --verify stop that came while this process
      // stopped makes this stop one of the run's exits, not a restart.
      if (
        interruptState.interrupted ||
        interruptState.timedOut ||
        interruptState.verified
      ) {
        const exit = {
          code: proc.child?.exitCode ?? null,
          signal: proc.child?.signalCode ?? null,
        };
        proc.state = "exited";
        proc.exit = exit;
        if (procs.every((p) => p.state === "exited")) {
          endRun(exit);
        }
        return;
      }
      proc.restarts += 1;
      try {
        start(proc);
      } catch (err) {
        proc.state = "exited";
        reportProcesses();
        logger.warn(stringifyUnknown(err));
      }
    };

    startDue();
    processControl.restart = (name) => {
      const proc = procs.find(({ app }) => app.name === name);
      if (proc) {
        void restart(proc);
      }
    };
    const stopApps = () =>
      Promise.all(
        procs.flatMap(({ child }) =>
          child ? [gracefulKill(child, ownGroup)] : [],
        ),
      );

    processControl.stop = () => {
      interruptState.interrupted = true;
      void stopApps();
    };
    if (inBackground && tail.stoppedEarly?.()) {
      processControl.stop();
    }

    verifyState.stop = () => {
      if (interruptState.interrupted || interruptState.timedOut) {
        return;
      }
      interruptState.verified = true;
      void stopApps();
    };
    if (verifyState.link) {
      verifyState.stop();
    }
    const signalApps = (signal: NodeJS.Signals) => {
      for (const { child } of procs) {
        if (child) {
          signalApp(child, signal, ownGroup);
        }
      }
    };
    const onSigint = () => {
      interruptState.interrupted = true;
      for (const { forwarder } of procs) {
        forwarder?.forward();
      }
    };
    const onSigterm = () => {
      interruptState.interrupted = true;
      signalApps("SIGTERM");
    };
    const onSighup = () => {
      interruptState.interrupted = true;
      signalApps("SIGHUP");
    };
    // `on`, not `once`: a second signal must reach the app too, not kill the
    // CLI and leave the app running.
    process.on("SIGINT", onSigint);
    process.on("SIGTERM", onSigterm);
    // In its own group the app no longer gets the hangup sent to the CLI's
    // group or session, so pass it on.
    if (ownGroup) {
      process.on("SIGHUP", onSighup);
    }

    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    if (timeout > 0) {
      timeoutId = setTimeout(() => {
        // The user already stopped the app, so it is shutting down: let it
        // finish and keep its exit code.
        if (interruptState.interrupted || interruptState.verified) {
          return;
        }
        if (!flags.verify) {
          logger.info(`Stopping after ${timeout}s (--timeout)…`);
        }
        interruptState.timedOut = true;
        void stopApps();
      }, timeout * 1000);
    }

    let exit: ChildExit;
    try {
      exit = yield* records.until(runEnded);
    } finally {
      ended = true;
      for (const { stopProbe } of procs) {
        stopProbe?.();
      }
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId);
      }
      // A wrapper such as `go run` can exit while the app it started keeps
      // running, and the other apps of a run keep running when one exits.
      // Stop what is left, with the signal handlers still installed so a
      // second signal reaches the group instead of killing the CLI
      // mid-cleanup.
      if (
        procs.length > 1 ||
        (ownGroup &&
          (interruptState.interrupted ||
            interruptState.timedOut ||
            interruptState.verified))
      ) {
        await stopApps();
      }
      for (const { forwarder } of procs) {
        forwarder?.dispose();
      }
      process.removeListener("SIGINT", onSigint);
      process.removeListener("SIGTERM", onSigterm);
      process.removeListener("SIGHUP", onSighup);
      // The receiver must still be up to take the last lines.
      await Promise.all(
        procs.flatMap(({ capture }) => (capture ? [capture.close()] : [])),
      );
      // A line a process left open still gets its name.
      for (const { output } of procs) {
        if (apps.length > 1) {
          output?.stdout.end();
          output?.stderr.end();
        }
      }
      // An attached or session tail gets the last batch back over the
      // network; give it a moment before the stream is closed, also so a
      // run doesn't say it got nothing while its last events are on the way.
      if ((captureOutput && useJson) || !(traceLinks || arrivals.telemetry)) {
        await new Promise((resolve) => setTimeout(resolve, TAIL_SETTLE_MS));
      }
      await tail.cleanup();
      await releaseSession(spawnFailed);
    }
    // The records that came in while the run wound down
    yield* records.until(Promise.resolve());

    const exitCode = exit.signal
      ? signalExitCode(exit.signal)
      : (exit.code ?? EXIT.GENERAL);
    // An app that crashed says why itself, and a tail that stopped early
    // can't tell whether anything arrived.
    const crashed =
      exitCode !== 0 && !interruptState.interrupted && !interruptState.timedOut;
    if (
      !(traceLinks || arrivals.telemetry || crashed || tail.stoppedEarly?.())
    ) {
      logger.warn(
        nothingArrivedNotice({
          housekeeping: arrivals.housekeeping,
          needsDsn,
          worker,
          userDsn,
          session: daemonSession?.label,
          url,
          pinPort: flags.port || DEFAULT_LOCAL_DSN_PORT,
          workerHint: `A Worker sends nothing until it handles a request. ${wranglerSetupHint()}`,
          agent: detectAgent() !== undefined,
        }),
      );
    }
    if (traceLinks && !interruptState.interrupted) {
      reportTraceVerification({
        link: verifyState.link,
        traceLinks,
        timeout: interruptState.timedOut ? timeout : undefined,
        exitCode,
        session:
          flags.session === undefined
            ? undefined
            : flags.session || basename(this.cwd),
      });
      return;
    }
    // How the app ends once --timeout stops it depends on the app (0, 143,
    // 137, ...), so report the timeout itself.
    if (interruptState.timedOut) {
      logger.info(`Stopped after ${timeout}s (--timeout)`);
      this.process.exitCode = EXIT.RUN_TIMEOUT;
      return;
    }
    if (exitCode === 0) {
      return;
    }
    // The user stopped the app: however it ended is what they asked for, so
    // exit with its code and print no error.
    if (interruptState.interrupted) {
      this.process.exitCode = exitCode;
      return;
    }
    throw new CliError(
      exit.signal
        ? `Process exited with code ${exitCode} (killed by ${exit.signal})`
        : `Process exited with code ${exitCode}`,
      exitCode,
    );
  },
});

/** One app a run starts: its name, its argv or one shell command, and its env. */
type AppCommand = {
  /** Its `--app` name, or its position; see `process-names.ts`. */
  name: string;
  args: string[];
  /** Whether `args` is one shell command line, or the shell that runs it. */
  shell: boolean | string;
  cwd: string;
  env: Record<string, string | undefined>;
  /** Where its captured output goes. */
  captureUrl: string;
  /** The session DSN the app gets as SENTRY_DSN, if any. */
  childDsn: string | undefined;
  endsRun: NonNullable<NamedCommand["endsRun"]>;
  /** The shell command it came from, with its dependencies and probe. */
  named?: NamedCommand;
};

/** The error for an app that could not start, naming its shell if it has one. */
function appSpawnError(
  { args, shell, cwd }: Pick<AppCommand, "args" | "shell" | "cwd">,
  error: unknown,
): CliError {
  return spawnFailureError(
    typeof shell === "string" ? shell : (args[0] ?? ""),
    error,
    cwd,
  );
}

/** Where a process's stdout and stderr go when the run reads them. */
type ProcessOutput = { stdout: Writable; stderr: Writable };

/** One process of a run, across its restarts. */
type RunProcess = {
  app: AppCommand;
  state: LocalProcess["state"];
  /** The process it runs now; a restart replaces it. */
  child?: ChildProcess;
  forwarder?: ReturnType<typeof interruptForwarder>;
  startedAt?: number;
  restarts: number;
  /** How it last ended on its own; a restart's stop doesn't count. */
  exit?: ChildExit | undefined;
  /** Whether its last readiness check passed. */
  ready?: boolean;
  stopProbe?: (() => void) | undefined;
  output: ProcessOutput | undefined;
  capture: OutputCapture | undefined;
};

/** Colors of the names before each line, in command order. */
const PREFIX_COLORS = [cyan, magenta, yellow, green, blue];

/** A process as the run reports it to the daemon. */
function describeProcess(proc: RunProcess): LocalProcess {
  const running = proc.state === "running";
  return {
    name: proc.app.name,
    command: proc.app.args.join(" "),
    state: proc.state,
    pid: running ? proc.child?.pid : undefined,
    startedAt: proc.startedAt,
    restarts: proc.restarts,
    exitCode: proc.exit?.code ?? undefined,
    signal: proc.exit?.signal ?? undefined,
    ready: running
      ? !proc.app.named?.readinessProbe || proc.ready === true
      : proc.state === "exited" && !processFailed(proc),
  };
}

/** How the wrapped app ended, from the child's `close` event. */
type ChildExit = {
  /** Exit code, or `null` when a signal killed it. */
  code: number | null;
  /** The signal that killed it, or `null` when it exited. */
  signal: NodeJS.Signals | null;
};

const CLEAN_EXIT: ChildExit = { code: 0, signal: null };

/**
 * How a run ends once every process has: with the first one that failed, or
 * with a plain failure when one only failed to start.
 */
function endOfAll(procs: readonly RunProcess[]): ChildExit {
  const failures = procs.filter(processFailed);
  return failures.length === 0
    ? CLEAN_EXIT
    : (failures.find(({ exit }) => exit)?.exit ?? {
        code: EXIT.GENERAL,
        signal: null,
      });
}

/** Why a dependency keeps a process from starting. */
const DEPENDENCY_FAILURES = {
  process_started: "did not start",
  process_completed: "did not run",
  process_completed_successfully: "did not complete successfully",
  process_healthy: "ended before it was ready",
};

/** Whether a process that exited failed, by its own success codes. */
function processFailed({ app, exit }: RunProcess): boolean {
  const code = exit?.signal === null ? exit.code : null;
  return !(code === 0 || app.named?.successExitCodes?.includes(code ?? -1));
}

/** What a process has done so far, for the ones that depend on it. */
function dependencyState(proc: RunProcess): DependencyState {
  const ended = proc.state === "exited";
  return {
    started: proc.startedAt !== undefined,
    ready: proc.ready === true,
    ended,
    succeeded: ended && !processFailed(proc),
  };
}

/**
 * How long to wait before passing on a SIGINT that the terminal seemed to
 * deliver already. Long enough for most apps to finish shutting down, so they
 * don't get a second SIGINT, which many treat as "force quit".
 */
const INTERRUPT_FALLBACK_MS = 3000;

/**
 * Pass the SIGINTs the CLI receives on to the child.
 *
 * Ctrl-C signals the terminal's whole foreground process group, which holds
 * the child too, so the first SIGINT is not resent while the child is in that
 * group: sending it twice made apps such as Flask run their shutdown twice.
 * The CLI can't tell Ctrl-C from `kill -INT <cli pid>`, though, so if the
 * child is still running {@link INTERRUPT_FALLBACK_MS} later it gets the
 * SIGINT anyway. Later SIGINTs are always passed on.
 */
function interruptForwarder(
  child: ChildProcess,
  ownGroup: boolean,
): {
  forward: () => void;
  dispose: () => void;
} {
  let received = 0;
  let fallback: ReturnType<typeof setTimeout> | undefined;
  const send = () => {
    clearTimeout(fallback);
    fallback = undefined;
    signalApp(child, "SIGINT", ownGroup);
  };
  return {
    forward() {
      received += 1;
      if (received > 1 || !terminalSignalsProcess(child.pid)) {
        send();
        return;
      }
      logger.debug("The terminal already sent SIGINT to the app");
      fallback = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          logger.debug("The app is still running; sending it SIGINT");
          send();
        }
      }, INTERRUPT_FALLBACK_MS);
    },
    dispose: () => clearTimeout(fallback),
  };
}

/** Default timeout for --verify when no explicit --timeout is given. */
const DEFAULT_VERIFY_TIMEOUT_S = 30;

/** One end of a trace link, for the terminal: `GET /api (sentry.python)`. */
function describeLinkSpan({ name, sdk }: TraceLinkSpan): string {
  const label = sanitize(name ?? "a span").trim();
  return sdk ? `${label} (${sanitize(sdk).trim()})` : label;
}

/**
 * Report how `local run --session --verify` ended: it passes only once a
 * trace links two services, and otherwise says what arrived instead.
 *
 * @param timeout - The verify timeout in seconds, when it ran out
 * @param exitCode - The app's exit code, when it exited on its own
 */
function reportTraceVerification({
  link,
  traceLinks,
  timeout,
  exitCode,
  session,
}: {
  link: TraceLink | undefined;
  traceLinks: TraceLinkTracker;
  timeout: number | undefined;
  exitCode: number;
  /** The session label, or undefined for a run of several apps. */
  session: string | undefined;
}): void {
  if (link) {
    logger.info(
      `Setup verified — trace ${link.traceId.slice(0, 8)} links ${describeLinkSpan(link.parent)} to ${describeLinkSpan(link.child)}`,
    );
    return;
  }
  if (timeout === undefined && exitCode !== 0) {
    throw new VerifyFailedError(
      `Process crashed with code ${exitCode}`,
      exitCode,
    );
  }
  const orphans = traceLinks.orphanCount();
  const traces = traceLinks.traceCount();
  const where = session === undefined ? "" : ` in session ${session}`;
  let note: string;
  if (orphans > 0) {
    const fix =
      session === undefined
        ? "Start it in this run too"
        : `Run it with --session ${session} too`;
    note = `${orphans === 1 ? "a segment continues a trace whose parent span" : `${orphans} segments continue traces whose parent spans`} never arrived, so the service that sent the request doesn't send its spans${session === undefined ? " to this run" : ` to session ${session}`}. ${fix}; in a browser, set tunnel to the prefixed SENTRY_SPOTLIGHT variable`;
  } else if (traces > 0) {
    note = `spans from ${traces === 1 ? "1 trace" : `${traces} traces`} arrived${where}, but no service continued another's trace. Add the API's origin to the browser's tracePropagationTargets and allow the sentry-trace and baggage headers in the API's CORS settings`;
  } else {
    note = `no spans arrived${where}. Turn on tracing in each service${session === undefined ? "" : `, run each one with --session ${session}`}, and send a request that crosses them`;
  }
  throw new VerifyFailedError(
    timeout === undefined
      ? `Process exited before a trace linked two services: ${note}`
      : `Verification timed out after ${timeout}s: ${note}`,
  );
}

/** Grace period before escalating SIGTERM to SIGKILL. */
const KILL_GRACE_MS = 5000;

/** How often to check whether the app's process group has exited. */
const GROUP_POLL_MS = 50;

/**
 * Send SIGTERM, wait up to {@link KILL_GRACE_MS}, then SIGKILL if still alive.
 * With its own process group the whole group is signalled, so a wrapper that
 * exited early does not leave the app it started running.
 */
async function gracefulKill(
  child: ChildProcess,
  ownGroup: boolean,
): Promise<void> {
  if (ownGroup) {
    await stopProcessGroup(child);
    return;
  }
  // No pid means the spawn failed: there is nothing to kill, and `close` may
  // never fire, so waiting for it would hang.
  if (child.exitCode !== null || child.pid === undefined) {
    return;
  }
  try {
    child.kill("SIGTERM");
  } catch (error) {
    logger.debug("Child already exited during graceful kill", error);
    return;
  }
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  const exited = await Promise.race([
    new Promise<true>((r) => child.on("close", () => r(true))),
    new Promise<false>((r) => {
      graceTimer = setTimeout(() => r(false), KILL_GRACE_MS);
    }),
  ]);
  clearTimeout(graceTimer);
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- exitCode changes while awaiting; TS keeps the earlier narrowing
  if (!exited && child.exitCode === null) {
    try {
      child.kill("SIGKILL");
    } catch (error) {
      logger.debug("Child already exited during graceful kill", error);
      return;
    }
    // Only await close if the child hasn't exited yet — avoids hanging
    // if close fired between SIGKILL and listener attachment.
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- exitCode changes while awaiting; TS keeps the earlier narrowing
    if (child.exitCode === null) {
      await new Promise<void>((r) => child.on("close", () => r()));
    }
  }
}

/** SIGTERM the app's process group, then SIGKILL whatever is left after the grace period. */
async function stopProcessGroup(child: ChildProcess): Promise<void> {
  const pid = child.pid;
  if (pid === undefined || !appIsRunning(pid)) {
    return;
  }
  signalApp(child, "SIGTERM", true);
  if (!(await waitForAppExit(pid, KILL_GRACE_MS))) {
    signalApp(child, "SIGKILL", true);
    await waitForAppExit(pid, KILL_GRACE_MS);
  }
  if (child.exitCode === null && child.signalCode === null) {
    await new Promise<void>((r) => child.once("close", () => r()));
  }
}

/** Wait until no process is left in the group `pid`, up to `ms`. */
async function waitForAppExit(pid: number, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (appIsRunning(pid)) {
    if (Date.now() >= deadline) {
      return false;
    }
    // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
    await new Promise((r) => setTimeout(r, GROUP_POLL_MS));
  }
  return true;
}

/**
 * Bind the verify receiver without waiting out another listener.
 *
 * The receiver only lives until the first envelope and every URL the app gets
 * is built from the bound port, so any free port works. The default port is
 * tried first for SDKs that hard-code it, and a busy default (most often the
 * daemon) falls back to an OS-assigned port. A busy `--port` the user chose
 * fails right away.
 */
async function listenForVerify(
  app: Hono,
  port: number | undefined,
  host: string,
): Promise<{ server: Server; port: number; fellBack: boolean }> {
  try {
    const bound = await tryListen(app, port ?? DEFAULT_PORT, host, {
      retries: 0,
    });
    return { ...bound, fellBack: false };
  } catch (err) {
    if (!(err instanceof ValidationError && err.field === PORT_IN_USE_FIELD)) {
      throw err;
    }
    if (port !== undefined) {
      throw new ValidationError(
        `Port ${port} is already in use. Stop whatever holds it, pass a different --port, or omit --port to verify on a free port.`,
        PORT_IN_USE_FIELD,
      );
    }
    const bound = await tryListen(app, 0, host, { retries: 0 });
    logger.info(
      freePortNotice(DEFAULT_PORT, bound.port, "is held by another process"),
    );
    return { ...bound, fellBack: true };
  }
}

/**
 * Run in --verify mode: start a background server, subscribe to the buffer
 * for the first envelope, and race between envelope arrival, timeout,
 * and child exit.
 */
// oxlint-disable-next-line require-yield -- The command contract requires an async generator even when it yields no output.
async function* runWithVerify(
  args: string[],
  flags: RunFlags,
  cwd: string,
  commandSource: string,
  /** The named command that `args` holds as one shell command line, if any. */
  named?: NamedCommand,
): AsyncGenerator<never, void, unknown> {
  const shell = named ? (named.shell ?? true) : false;
  const retention = createLocalRetentionBuffer(flags["max-envelopes"]);
  const buffer = retention.buffer;
  const app = buildApp(buffer, {
    uiActions: isLoopbackHost(flags.host),
    retention,
    allowedOrigins: flags["allowed-origin"],
  });
  const {
    server,
    port: boundPort,
    fellBack,
  } = await listenForVerify(app, flags.port, flags.host);
  const url = formatLocalServerUrl(flags.host, boundPort);
  // No viewer link: this receiver shuts down after the first envelope.
  logger.info(`Verify server listening on ${bold(url)}`);

  const spotlightUrl = `${url}/stream`;

  // Only telemetry the active filters show counts: an SDK sends sessions and
  // client reports even when nothing else reaches Sentry Local. Remember what
  // did arrive, so a timeout can say the SDK connected.
  const activeFilters = new Set(flags.filter);
  const uncountedTypes = new Set<string>();
  let subscriptionId: string | undefined;
  const envelopeReceived = new Promise<void>((resolveEnvelope) => {
    subscriptionId = buffer.subscribe((container) => {
      if (envelopeHasTelemetry(container, activeFilters)) {
        resolveEnvelope();
        return;
      }
      for (const [{ type }] of container.getParsedEnvelope()?.envelope[1] ??
        []) {
        // Item types are untrusted input that ends up in the terminal.
        const safeType = type ? sanitize(type).trim() : "";
        if (safeType) {
          uncountedTypes.add(safeType);
        }
      }
    });
  });
  const connectedNote = (): string | undefined => {
    if (uncountedTypes.size === 0) {
      return;
    }
    const filters = [...activeFilters].map((f) => `-f ${f}`).join(" ");
    return `the SDK connected but sent only ${[...uncountedTypes].join(", ")}${filters ? ` (nothing matching ${filters})` : ""}`;
  };

  const childEnv = buildChildEnv(spotlightUrl, commandSource, cwd, named?.env);
  const argv = shell ? (args[0] ?? "").trim().split(/\s+/) : args;
  const placeholderDsn =
    takesPlaceholderDsn(argv, commandSource) &&
    (await hasNoDsn({ cwd, env: childEnv })) &&
    (await startPlaceholderDsn());
  if (placeholderDsn) {
    childEnv["SENTRY_DSN"] = placeholderDsn;
  }
  // A shell command line runs as is, as each app of a multi-command run does.
  const wrangler = shell
    ? { args, injected: false }
    : await injectWranglerSpotlightBinding(args, spotlightUrl, cwd);
  if (wrangler.injected) {
    logger.info(wranglerInjectedMessage());
  }

  let child: ChildProcess;
  const useJson = flags.json;
  // The shell passes no signal on, so its app gets its own group to stop.
  const ownGroup = shell
    ? process.platform !== "win32"
    : startsOwnProcessGroup();
  try {
    const [cmd = "", ...cmdArgs] = wrangler.args;
    const options = {
      cwd,
      env: childEnv,
      stdio: childStdio(useJson),
      detached: ownGroup,
    };
    child = shell
      ? spawn(cmd, [], { ...options, shell })
      : spawnUserCommand(cmd, cmdArgs, { ...options, resolveCwd: cwd });
    forwardChildOutput(child, useJson);
  } catch (err) {
    await shutdownServer(server);
    throw appSpawnError({ args: wrangler.args, shell, cwd }, err);
  }

  const signalState: { current: NodeJS.Signals | null } = { current: null };
  const interrupts = interruptForwarder(child, ownGroup);
  const onSigint = () => {
    signalState.current = "SIGINT";
    interrupts.forward();
  };
  const onSigterm = () => {
    signalState.current = "SIGTERM";
    signalApp(child, "SIGTERM", ownGroup);
  };
  const onSighup = () => {
    signalState.current = "SIGHUP";
    signalApp(child, "SIGHUP", ownGroup);
  };
  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);
  // In its own group the app no longer gets the hangup sent to the CLI's
  // group or session, so pass it on.
  if (ownGroup) {
    process.on("SIGHUP", onSighup);
  }

  // A spawn failure (e.g. ENOENT) emits `error`; `close` may also fire with
  // a negative errno code, which is not a real exit code of the app.
  let spawnError: Error | undefined;
  const childExited = new Promise<{ kind: "exited"; code: number }>((r) => {
    child.on("close", (code) =>
      r({ kind: "exited" as const, code: code ?? 1 }),
    );
    child.on("error", (err) => {
      logger.debug(`Child process error: ${err.message}`);
      spawnError = err;
      r({ kind: "exited" as const, code: 1 });
    });
  });

  const verifyTimeout =
    flags.timeout > 0 ? flags.timeout : DEFAULT_VERIFY_TIMEOUT_S;

  const racers: Promise<
    | { kind: "envelope" }
    | { kind: "exited"; code: number }
    | { kind: "timeout" }
  >[] = [
    envelopeReceived.then(() => ({ kind: "envelope" as const })),
    childExited,
  ];

  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  if (verifyTimeout > 0) {
    racers.push(
      new Promise<{ kind: "timeout" }>((r) => {
        timeoutHandle = setTimeout(
          () => r({ kind: "timeout" as const }),
          verifyTimeout * 1000,
        );
      }),
    );
  }

  let outcome:
    | { kind: "envelope" }
    | { kind: "exited"; code: number }
    | { kind: "timeout" };
  try {
    outcome = await Promise.race(racers);
  } finally {
    if (timeoutHandle !== undefined) {
      clearTimeout(timeoutHandle);
    }
  }

  // Clean up — keep signal handlers active during graceful kill
  try {
    await gracefulKill(child, ownGroup);
  } finally {
    if (subscriptionId) {
      buffer.unsubscribe(subscriptionId);
    }
    interrupts.dispose();
    process.removeListener("SIGINT", onSigint);
    process.removeListener("SIGTERM", onSigterm);
    process.removeListener("SIGHUP", onSighup);
    await shutdownServer(server);
  }

  // Re-emit the signal after cleanup so the default handler terminates the
  // process instead of continuing with the outcome switch below.
  if (signalState.current) {
    process.kill(process.pid, signalState.current);
    return;
  }

  switch (outcome.kind) {
    case "envelope": {
      logger.info(
        "Setup verified — your app is sending events to Sentry Local",
      );
      return;
    }
    case "timeout": {
      const connected = connectedNote();
      if (connected) {
        // The SDK reached this receiver, so the DSN and port hints don't apply.
        throw new VerifyFailedError(
          `Verification timed out after ${verifyTimeout}s: ${connected}`,
        );
      }
      if (wrangler.injected) {
        logger.warn(
          `A Worker sends nothing until it handles a request, so send one to it while --verify waits. ${wranglerSetupHint()}`,
        );
      } else {
        logger.warn(
          `SDKs without Spotlight support, such as Go and Rust, need SENTRY_DSN=${localDsn(url)} instead.`,
        );
      }
      if (fellBack) {
        // An SDK that ignores SENTRY_SPOTLIGHT still sends to the busy default
        // port, so it reaches whatever holds that port instead of this receiver.
        logger.warn(
          freePortNotice(DEFAULT_PORT, boundPort, "is held by another process"),
        );
      }
      throw new VerifyFailedError(
        `Verification timed out after ${verifyTimeout}s — no events received from the SDK`,
      );
    }
    case "exited": {
      if (spawnError) {
        throw appSpawnError({ args: wrangler.args, shell, cwd }, spawnError);
      }
      if (outcome.code === 0) {
        const connected = connectedNote();
        throw new VerifyFailedError(
          connected
            ? `Process exited before verifying: ${connected}`
            : "Process exited before sending any events",
        );
      }
      throw new VerifyFailedError(
        `Process crashed with code ${outcome.code}`,
        outcome.code,
      );
    }
    default: {
      throw new CliError("Unexpected verification outcome", EXIT.GENERAL);
    }
  }
}
