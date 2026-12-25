/**
 * sentry local run
 *
 * Run a command with the local dev server enabled. Injects `SENTRY_DSN` and
 * `SENTRY_SPOTLIGHT`, since server SDKs read either or both, plus the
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
import type { Server } from "node:http";
import type { Writable } from "node:stream";
import { join, relative, resolve, sep } from "node:path";
import { isatty } from "node:tty";
import type { Hono } from "hono";
import type { SentryContext } from "../../context.js";
import { sentry } from "../../lib/app-identity.js";
import {
  signalApp,
  startsOwnProcessGroup,
  terminalSignalsProcess,
} from "../../lib/child-signals.js";
import { buildCommand } from "../../lib/command.js";
import { detectFromEnv, SENTRY_DSN_ENV } from "../../lib/dsn/env.js";
import { detectFromAllEnvFiles } from "../../lib/dsn/env-file.js";
import {
  parseBindHost,
  parseText,
  textParser,
} from "../../lib/completion-target.js";
import { detectAgent } from "../../lib/detect-agent.js";
import {
  detectDevCommand,
  readComposeWithoutApp,
} from "../../lib/dev-script.js";
import { detectDocsContext } from "../../lib/docs-context.js";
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
import { bold } from "../../lib/formatters/colors.js";
import {
  type FilterValue,
  createReplayTracker,
  envelopeHasTelemetry,
  formatEnvelopeLines,
  formatEnvelopeLinesJson,
  type FormatValue,
  printLocalViewerHint,
  commandArg,
  sanitize,
} from "../../lib/formatters/local.js";
import { setInteractivePromptsAllowed } from "../../lib/interactive-prompts.js";
import { logger } from "../../lib/logger.js";
import { prompt } from "../../lib/prompt.js";
import { canShowSelectPrompt } from "../../lib/select-prompt.js";
import { spawnFailureError } from "../../lib/spawn-failure.js";
import { spawnUserCommand, windowsEnvKey } from "../../lib/windows-spawn.js";
import {
  injectWranglerSpotlightBinding,
  wranglerInjectedMessage,
  wranglerSetupHint,
} from "../../lib/wrangler.js";
import {
  type LocalDaemonSession,
  leasedStreamUrl,
  processSessionUrls,
  releaseLocalDaemonSession,
  reportLocalDaemonProcesses,
} from "./daemon.js";
import { type AppPortForContainer, startAppPort } from "./app-port.js";
import {
  buildApp,
  consumeSSE,
  type ConsumeSSEOptions,
  DEFAULT_PORT,
  isLoopbackHost,
  isServerRunning,
  configureExistingRetention,
  type JsonOutput,
  LOCAL_ATTRIBUTES_FLAG,
  LOCAL_FILTER_FLAG,
  LOCAL_FORMAT_FLAG,
  LOCAL_TAIL_OUTPUT,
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
  type ArrivalTracker,
  createArrivalTracker,
  dsnHint,
  localDsn,
  nothingArrivedNotice,
} from "./run-arrivals.js";
import {
  createTraceLinkTracker,
  type TraceLink,
  type TraceLinkEnvelope,
  type TraceLinkSpan,
  type TraceLinkTracker,
} from "./trace-links.js";
import {
  createOutputCapture,
  createProcessPrefixes,
  insideOutputCapture,
  type OutputCapture,
  outputCaptureEnv,
  prefixLines,
  SETTLE_MS,
  tailShowsContainer,
} from "./output-capture.js";
import {
  type ComposeProject,
  type InjectedCompose,
  composeWords,
  injectComposeEnv,
  parseComposeCommand,
  readComposeProject,
} from "./docker-compose.js";
import {
  formatProcessCompose,
  hasProcessCompose,
  NEW_FILENAME,
  readProcessCompose,
  writeProcessCompose,
} from "./process-compose.js";
import {
  type DependencyState,
  dependencyStatus,
} from "./process-dependencies.js";
import {
  type AppFolder,
  type NamedCommand,
  parseAppCwdFlag,
  parseAppFlag,
  placeApps,
  SINGLE_COMMAND_NAME,
} from "./process-names.js";
import { defaultSessionName, parseSessionName } from "./session-name.js";
import { startProbe } from "./readiness-probe.js";
import { joinCommandSession } from "./command-session.js";
import { splitSessionArgument } from "./run-session-argument.js";
import {
  formatDetachedRun,
  runDetached,
  takeDetachedMarker,
  validateDetach,
} from "./detached-run.js";
import { createPageVisitor } from "./page-visit.js";
import { COMPOSE_STOP_GRACE_MS, gracefulKill } from "./stop-app.js";
import {
  appOptions,
  findSuggestedApps,
  type SuggestedApp,
} from "./suggested-apps.js";
import { addItemTypes, waitForServices } from "./verify-services.js";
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
  session?: string | undefined;
  readonly "max-envelopes"?: number;
  readonly "capture-output": boolean;
  readonly "allowed-origin"?: readonly string[];
  /** `--app name=command` values, one per process. */
  readonly app?: readonly NamedCommand[];
  /** `--app-cwd name=folder` values, for apps not in a folder of their name. */
  readonly "app-cwd"?: readonly AppFolder[];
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
 * The variable that keeps a run from giving an app a DSN of its own: a DSN in
 * the environment is the user's choice, unless it came from `dsnFile`, and
 * SDKs would send the app's telemetry through an HTTP proxy.
 *
 * A framework-prefixed DSN counts too, although the app may not use it: code
 * such as `SENTRY_DSN || NEXT_PUBLIC_SENTRY_DSN` would take the run's DSN over it.
 */
function dsnBlocker(
  env: Record<string, string | undefined>,
  dsnFile: string | undefined,
): string | undefined {
  const { SENTRY_DSN: inherited, SENTRY_SPOTLIGHT: url } = process.env;
  // A run inside another one replaces the outer run's DSN, as it replaces its
  // URL. With both, each event would reach both runs.
  const fromOuterRun =
    url !== undefined &&
    URL.canParse(url) &&
    env["SENTRY_DSN"] === inherited &&
    inherited === localDsn(url);
  if (!(dsnFile || fromOuterRun)) {
    const variable = env["SENTRY_DSN"]
      ? SENTRY_DSN_ENV
      : detectFromEnv(env)?.sourcePath;
    if (variable) return variable;
  }
  return ["http_proxy", "HTTP_PROXY"].find((name) => env[name]);
}

/** Dotenv files a warning names at most. */
const MAX_DOTENV_FILES = 3;

/**
 * Say which dotenv files set a DSN that this run's own replaces. Dotenv loaders
 * keep variables that are already set.
 */
async function warnReplacedDsns(
  commands: readonly Partial<NamedCommand>[],
  cwd: string,
): Promise<void> {
  const files = new Set<string>();
  for (const { cwd: directory = cwd, dsnFile, env } of commands) {
    if (dsnBlocker({ ...process.env, ...env }, dsnFile)) continue;
    if (dsnFile) files.add(dsnFile);
    // oxlint-disable-next-line no-await-in-loop -- apps mostly share one directory
    const { dsns } = await detectFromAllEnvFiles(directory);
    for (const { sourcePath } of dsns) {
      if (sourcePath) files.add(relative(cwd, join(directory, sourcePath)));
    }
  }
  if (files.size === 0) return;
  const named = [...files].slice(0, MAX_DOTENV_FILES).join(", ");
  const more = files.size - MAX_DOTENV_FILES;
  logger.warn(
    `Found a DSN in ${named}${more > 0 ? ` and ${more} more` : ""}. This run sets SENTRY_DSN itself, so apps that read it don't send to Sentry. To use your own, set SENTRY_DSN in the environment.`,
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
  /** Called with each decoded envelope the receiver gets. */
  onEnvelope?: ((envelope: TraceLinkEnvelope) => void) | undefined;
};

/**
 * Pipe the app's output when this run reads it: to record it, or to keep
 * stdout exclusively for NDJSON when an agent requests JSON output.
 */
function childStdio(piped: boolean): StdioOptions {
  return piped ? ["inherit", "pipe", "pipe"] : "inherit";
}

/** Forward the wrapped app's piped output without contaminating NDJSON. */
function forwardChildOutput(child: ChildProcess, useJson: boolean): void {
  // oxlint-disable-next-line sentry-cli/no-process-stdout-in-commands -- the app's own stdout, passed through
  child.stdout?.pipe(useJson ? process.stderr : process.stdout, { end: false });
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
          onEnvelope(parsed.envelope);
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
    cleanup: async () => {
      buffer.unsubscribe(subscriptionId);
      logger.info("Stopping background server...");
      await shutdownServer(server);
    },
  };
}

/**
 * Say that this run listens on `boundPort` because `defaultPort` is taken.
 * An SDK that hard-codes the default port sends there instead, so the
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
        // The daemon stays up while it retains sessions, so a run that can't
        // use one gets its own receiver.
        return {
          running: false,
          heldNotice: (bound) =>
            freePortNotice(port, bound, "is held by the Local daemon"),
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

/**
 * Offer to write a process-compose file for the apps in the project's folders,
 * when a person is there to answer. Returns whether it did.
 */
async function offerProcessCompose(
  cwd: string,
  apps: readonly SuggestedApp[],
): Promise<boolean> {
  if (
    apps.length < 2 ||
    hasProcessCompose(cwd) ||
    !canShowSelectPrompt() ||
    process.env["CI"] ||
    detectAgent()
  ) {
    return false;
  }
  const text = await formatProcessCompose(apps);
  logger.info(
    `Nothing in this folder says what to start, but its folders have apps:\n\n${text}`,
  );
  const answer = await prompt(`Write this to ${NEW_FILENAME}?`, {
    type: "confirm",
    initial: false,
  });
  // Ctrl-C gives a symbol.
  if (answer !== true) {
    return false;
  }
  await writeProcessCompose(cwd, text);
  logger.info(
    `Wrote ${NEW_FILENAME}. Check its commands, and give apps that use the same port different ones. Then start them with ${sentry`local run`}.`,
  );
  return true;
}

/** The error shown when no command was given and none was detected. */
async function autoDetectErrorMessage(
  cwd: string,
  apps: readonly SuggestedApp[],
): Promise<string> {
  if (apps.length > 0) {
    return [
      "No command provided, and nothing in this folder says what to start.",
      "",
      `Found ${apps.map(({ directory, found }) => found ?? `${directory}/`).join(", ")}. Check this command, then run it:`,
      `  ${sentry`local run ${appOptions(apps, cwd)}`}`,
      ...(apps.length > 1
        ? [
            "Give apps that use the same port different ones. To keep the list, put it in a process-compose.yaml.",
          ]
        : []),
    ].join("\n");
  }
  const compose = await readComposeWithoutApp(cwd, process.env);
  const composeLines = compose
    ? [
        "",
        `${compose.filename} only starts ready-made images: ${compose.services.join(", ")}. If your app needs them, start them first:`,
        "  docker compose up -d",
        `If one of them is your app: ${sentry`local run -- docker compose up`}`,
      ]
    : [];
  return [
    "No command provided and could not auto-detect a dev script.",
    `Usage: ${sentry`local run -- <command>`}`,
    `Several apps: ${sentry`local run --app web='<command>' --app api='<command>'`}, or a process-compose.yaml`,
    ...composeLines,
    "",
    "Supported auto-detection:",
    "  - process-compose.yaml (each of its processes, by name)",
    "  - artisan (Laravel: composer run dev, or php artisan serve)",
    "  - Gemfile with bin/rails (Rails: bin/dev, or bin/rails server)",
    "  - package.json (scripts: dev, develop, serve, start:dev, start)",
    "  - manage.py (Django)",
    "  - a FastAPI app in app.py / main.py (uvicorn)",
    "  - a Flask app in app.py / main.py / wsgi.py (flask run)",
    "  - app.py / main.py (Python script)",
    "  - FLASK_APP in a Python project (flask run)",
    "  - Gemfile with config.ru (Rack)",
    "  - Cargo.toml with a binary target (Rust)",
    "  - go.mod with a main package (Go)",
    "  - compose.yaml / docker-compose.yml that builds or mounts your code (Docker Compose)",
    "  - Makefile with a dev target, or start, serve, run, ... that starts a server",
    "",
    "Python commands use the project's .venv or venv interpreter when present.",
  ].join("\n");
}

/**
 * Build the env vars for the child process.
 *
 * @param own - The process's own vars, over the CLI's
 * @param browserUrl - Where browser code sends. Bundlers inline it, so it
 *   should not change with every run.
 * @param inherited - What the process gets besides its own vars
 */
function buildChildEnv({
  spotlightUrl,
  commandSource,
  cwd,
  own = {},
  browserUrl,
  inherited,
}: {
  spotlightUrl: string;
  commandSource: string;
  cwd: string;
  own?: Record<string, string> | undefined;
  browserUrl: string;
  inherited: Record<string, string | undefined>;
}): Record<string, string | undefined> {
  const clientSpotlightVars = Object.fromEntries(
    CLIENT_SPOTLIGHT_PREFIXES.map((prefix) => [
      `${prefix}SENTRY_SPOTLIGHT`,
      browserUrl,
    ]),
  );
  let env: Record<string, string | undefined> = {
    ...inherited,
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

/**
 * Whether Python is the only language with a project file in a directory. With
 * several, any app may need the DSN: Go's SDK sends nothing without one.
 */
async function isPythonProject(directory: string): Promise<boolean> {
  const { languages } = await detectDocsContext(directory);
  return languages.length === 1 && languages[0] === "python";
}

/**
 * Give an app a loopback port of its own, and an environment that points its
 * SDK there. A log it sends then stops the capture of its output and no other
 * app's, and an SDK that drops the URL's path still reaches its session.
 */
async function buildAppEnv({
  ingestUrl,
  sessionDsn,
  commandSource,
  cwd,
  named = {},
  onEnvelope = () => {},
  container,
  copyTo,
}: {
  ingestUrl: string;
  /** Reaches `ingestUrl` when the app gets no port. */
  sessionDsn?: string | undefined;
  commandSource: string;
  cwd: string;
  named?: Partial<NamedCommand> | undefined;
  onEnvelope?: (envelope: TraceLinkEnvelope) => void;
  /** Set for a container, which reaches the run only through its port. */
  container?: AppPortForContainer;
  /** Another receiver that gets a copy of what the app sends. */
  copyTo?: string | undefined;
}): Promise<Pick<AppCommand, "env" | "childDsn" | "dsnBlockedBy">> {
  const port = await startAppPort(ingestUrl, onEnvelope, { container, copyTo });
  if (container && port === undefined) {
    throw new CliError(`can't listen on ${container.address}`);
  }
  const appUrl =
    port === undefined
      ? undefined
      : `${formatLocalServerUrl(container?.host ?? "127.0.0.1", port)}/stream`;
  // Browser code can't use a container's address, and Compose recreates a
  // container whose environment changes, so it gets the same port on loopback.
  const browserPort =
    !container || container.address === "127.0.0.1"
      ? container && port
      : await startAppPort(ingestUrl, onEnvelope, {
          container: { ...container, address: "127.0.0.1" },
          copyTo,
        });
  const env = buildChildEnv({
    spotlightUrl: appUrl ?? ingestUrl,
    commandSource,
    cwd,
    own: named.env,
    browserUrl:
      browserPort === undefined
        ? ingestUrl
        : `${formatLocalServerUrl("localhost", browserPort)}/stream`,
    inherited: container ? {} : process.env,
  });
  const dsnBlockedBy = dsnBlocker(env, named.dsnFile);
  const ownDsn = appUrl ? localDsn(appUrl) : sessionDsn;
  const directory = named.cwd ?? cwd;
  if (!dsnBlockedBy && (await isPythonProject(directory))) {
    // With a DSN, sentry-python sends only sampled traces to Spotlight, until
    // getsentry/sentry-python#8604 is released. Dotenv loaders keep an empty
    // variable, so it keeps a dotenv file's DSN out. Without one to keep out
    // it stays unset, as some settings classes reject an empty URL.
    const inDotenv =
      named.dsnFile || (await detectFromAllEnvFiles(directory)).dsns.length > 0;
    env["SENTRY_DSN"] = inDotenv ? "" : undefined;
    return { env, childDsn: undefined, dsnBlockedBy };
  }
  const childDsn = dsnBlockedBy ? undefined : ownDsn;
  if (childDsn) env["SENTRY_DSN"] = childDsn;
  return { env, childDsn, dsnBlockedBy };
}

/** Give each service of a Compose project a port of its own on the run. */
async function startCompose(
  project: ComposeProject,
  ingestUrlOf: (service: string) => string,
  cwd: string,
  onEnvelope?: (service: string, envelope: TraceLinkEnvelope) => void,
  copyTo?: string,
): Promise<(InjectedCompose & Pick<AppCommand, "dsnBlockedBy">) | undefined> {
  let dsnBlockedBy: string | undefined;
  const injected = await injectComposeEnv(project, async (service) => {
    const app = await buildAppEnv({
      ingestUrl: ingestUrlOf(service.name),
      commandSource: "",
      cwd,
      named: service,
      container: project.portFor(service.name),
      onEnvelope: (envelope) => onEnvelope?.(service.name, envelope),
      copyTo,
    });
    dsnBlockedBy ??= app.dsnBlockedBy;
    return app.env;
  });
  return injected && { ...injected, dsnBlockedBy };
}

/** An app that is a Compose command, and what it starts if that is known. */
type ComposeApp = {
  args: string[];
  cwd: string;
  project: ComposeProject | undefined;
};

/** The Compose commands among a run's apps, by name. `argv` is the only app's. */
async function readComposeApps(
  apps: readonly NamedCommand[],
  runCwd: string,
  argv: string[] | undefined,
): Promise<ReadonlyMap<string, ComposeApp>> {
  const found = new Map<string, ComposeApp>();
  for (const { name, command, cwd = runCwd, env } of apps) {
    const args = argv ?? composeWords(command);
    if (!(args && parseComposeCommand(args))) continue;
    // oxlint-disable-next-line no-await-in-loop -- a run has one, or very few
    const project = await readComposeProject(args, cwd, env);
    found.set(name, { args, cwd, project });
  }
  return found;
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
  shellCommands?: readonly NamedCommand[] | undefined;
};

/**
 * Take the commands from --app or after --, or else detect them in `cwd`.
 * Undefined when the user took the offer of a process-compose file to check.
 */
async function resolveCommands(
  apps: readonly NamedCommand[],
  stripped: string[],
  {
    cwd,
    folders,
    verify,
  }: { cwd: string; folders: readonly AppFolder[]; verify: boolean },
): Promise<ResolvedCommands | undefined> {
  const given = { args: stripped, commandSource: "" };
  const placed = placeApps(apps, folders, cwd);
  if (placed.length > 0) {
    if (stripped.length > 0) {
      throw new ValidationError(
        "Pass commands with --app or after --, not both.",
        "app",
      );
    }
    return { ...given, shellCommands: placed };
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
    const apps = await findSuggestedApps(cwd);
    if (await offerProcessCompose(cwd, apps)) {
      return undefined;
    }
    throw new ValidationError(
      await autoDetectErrorMessage(cwd, apps),
      "command.missing",
    );
  }
  // --verify wants a trace across several processes, but only the first
  // telemetry of one, so there make starts them all, as `make dev` would.
  if (detected.makeProcesses && !verify) {
    const processes = detected.makeProcesses.map(
      ({ name, command, after }): NamedCommand => ({
        name,
        command,
        endsRun: "never",
        dependsOn: after
          ? [{ name: after, condition: "process_completed_successfully" }]
          : [],
      }),
    );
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
  };
}

export const runCommand = buildCommand({
  docs: {
    brief: "Run a command with the local dev server enabled",
    fullDescription:
      "Start your app and see its errors, traces, and logs on your machine.\n" +
      "No Sentry account or DSN needed. With no command, it starts the\n" +
      "processes in process-compose.yaml, or else your project's dev command.\n\n" +
      "Most server SDKs need no setup, and neither do apps that export\n" +
      "OpenTelemetry over HTTP. For browser apps, Deno, and Cloudflare Workers,\n" +
      "see https://cli.sentry.dev/commands/local/#sdk-setup\n\n" +
      "The run sets SENTRY_DSN, so one in a .env file isn't used and events\n" +
      "stay on your machine. To send them to Sentry too, set SENTRY_DSN in\n" +
      "the environment.\n\n" +
      "Each line the app prints also becomes a log, until the app sends its\n" +
      "own logs to Sentry.\n\n" +
      "Events stay in a session for three hours after the app exits.\n\n" +
      "One word before -- or with --app is short for --session: 'local run\n" +
      "web -- npm run dev' runs in the session web. A word with other\n" +
      "characters than letters, numbers, hyphens, underscores and dots, such\n" +
      "as ./dev.sh, is the command, and so is one with an option after --.\n\n" +
      "'sentry local session close' stops a detached run.\n\n" +
      "With --json, the app's output is in the JSON stream, as log records.",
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
          "local run web -- npm run dev",
          "local session list --json",
          "local session view web --json",
          "local session retention web --max-envelopes 2000",
          "issue list @local/web --json",
          "issue view @local/<issue-id> --json",
          "trace list @local/web --json",
          "trace view @local/<trace-id> --json",
          "log list @local/web --json",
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
          "local run app --app api='python manage.py runserver' --app web='npm run dev'",
          "local session restart app api",
        ],
      },
      {
        description:
          "Start the project's processes in the background, wait until they are ready, then read their logs and stop them",
        run: [
          "local run --wait --timeout 60 --session app",
          "local tail app --once",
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
    human: formatDetachedRun,
  },
  parameters: {
    positional: {
      kind: "array",
      parameter: {
        brief:
          "Command to run, or several quoted commands to start together. One word before -- or with --app names the session",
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
      filter: LOCAL_FILTER_FLAG,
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
      attributes: LOCAL_ATTRIBUTES_FLAG,
      open: {
        kind: "boolean",
        brief: "Open Sentry Local UI in the browser",
        default: false,
      },
      "max-envelopes": OPTIONAL_MAX_ENVELOPES_FLAG,
      "capture-output": {
        kind: "boolean",
        brief:
          "Record the app's output as logs; --no-capture-output gives the app its terminal back",
        default: true,
      },
      "allowed-origin": ALLOWED_ORIGIN_FLAG,
      app: {
        kind: "parsed",
        parse: textParser(parseAppFlag),
        placeholder: "name=command",
        brief:
          "Start a named app through the shell, as in --app web='npm run dev' (repeatable). It runs in the folder with its name, if there is one; web@root runs in the current folder",
        variadic: true,
        optional: true,
      },
      "app-cwd": {
        kind: "parsed",
        parse: textParser(parseAppCwdFlag),
        placeholder: "name=folder",
        brief:
          "Folder that a named app runs in, as in --app-cwd api=services/api (repeatable)",
        variadic: true,
        optional: true,
      },
      session: {
        kind: "parsed",
        parse: parseSessionName,
        brief:
          "Capture into the open session with this name, or create one (default: the directory name)",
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
  async *func(this: SentryContext, flags: RunFlags, ...words: string[]) {
    // Library calls have no argv.
    const argv = (this.process as Partial<NodeJS.Process> | undefined)?.argv;
    const { session, command: rawArgs } = splitSessionArgument(words, argv, {
      hasApps: (flags.app?.length ?? 0) > 0,
      session: flags.session,
    });
    if (session !== flags.session) {
      flags.session = session;
      // Makes a word that was meant as part of the command easy to spot.
      const running =
        flags.app?.map(({ name }) => name).join(", ") ?? rawArgs.join(" ");
      logger.info(`Running ${running} in session ${session}`);
    }
    // `-F json` is the hidden spelling of `--json` from before it existed.
    if (flags.format === "json") {
      flags.json = true;
      setInteractivePromptsAllowed(false);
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
    const resolved = await resolveCommands(flags.app ?? [], stripped, {
      cwd: this.cwd,
      folders: flags["app-cwd"] ?? [],
      verify: flags.verify,
    });
    if (!resolved) {
      return;
    }
    const { args, commandSource, shellCommands } = resolved;
    const named: readonly NamedCommand[] = shellCommands ?? [
      { name: SINGLE_COMMAND_NAME, command: args.join(" ") },
    ];
    const composeApps = await readComposeApps(
      named,
      this.cwd,
      shellCommands ? undefined : args,
    );
    // A background run has no terminal to warn on, so the run that starts it does.
    if (!inBackground) {
      await warnReplacedDsns(
        named.flatMap<Partial<NamedCommand>>(
          (app) => composeApps.get(app.name)?.project?.services ?? [app],
        ),
        this.cwd,
      );
    }
    if (detach) {
      const exitCode = yield* runDetached({
        apps: flags.app?.length ? (shellCommands ?? []) : [],
        command: stripped,
        expected: shellCommands ?? [{ name: SINGLE_COMMAND_NAME }],
        label: flags.session || defaultSessionName(this.cwd),
        cwd: this.cwd,
        host: flags.host,
        port: flags.port,
        maxEnvelopes: flags["max-envelopes"],
        wait: flags.wait,
        timeoutS: flags.timeout,
        json: flags.json,
        open: flags.open,
      });
      if (exitCode !== undefined) this.process.exitCode = exitCode;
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
      const [composeApp] = composeApps.values();
      const command = single ? [single.command] : args;
      yield* runWithVerify(composeApp?.args ?? command, flags, {
        cwd: single?.cwd ?? this.cwd,
        commandSource,
        named: single,
        composeProject: composeApp?.project,
      });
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
    // What each app sent, so --verify visits only the page of a silent one.
    const sent = new Map<string, ArrivalTracker>();
    const noteSender = (name: string, envelope: TraceLinkEnvelope) => {
      const tracker = sent.get(name) ?? createArrivalTracker(runStart);
      sent.set(name, tracker);
      tracker.add(envelope);
    };
    const verifyState: {
      link?: TraceLink | undefined;
      stop?: () => void;
    } = {};
    // A run inside a capturing run leaves the output to the outer one.
    // A background run has no terminal, so nothing else shows its output.
    const captureOutput =
      flags["capture-output"] && (inBackground || !insideOutputCapture());
    // By app name.
    const captures = new Map<string, OutputCapture>();
    const onEnvelope = (envelope: TraceLinkEnvelope) => {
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
    const joined = await joinCommandSession(flags, this.cwd);
    const tail = joined
      ? await (async () => {
          if (joined.reused) {
            logger.info(
              `Joining open session ${bold(joined.label)} (${joined.id})`,
            );
          } else if (!flags.session) {
            logger.info(
              `Session ${bold(joined.label)} (${joined.id}). See its events later with ${sentry`local tail ${commandArg(joined.label)}`}.`,
            );
          }
          if (joined.otherServer) {
            logger.info(
              `Your app's events also go to the server at ${bold(joined.otherServer)}.`,
            );
          }
          daemonSession = joined;
          daemonSessionId = joined.id;
          daemonIngestUrl = joined.ingestUrl;
          daemonStreamUrl = joined.streamUrl;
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
              streamUrl: leasedStreamUrl(joined),
              url: new URL(joined.streamUrl).origin,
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
    // For the notice when nothing arrives: what kept the apps from getting a
    // DSN, and whether the app is a Worker.
    let dsnBlockedBy: string | undefined;
    let worker = false;
    const composeFiles: InjectedCompose[] = [];
    const removeComposeFiles = () =>
      Promise.all(composeFiles.map(({ cleanup }) => cleanup()));
    // Whether the daemon takes this run's process states, for restarts.
    let reportsProcesses = false;
    const runPid = inBackground ? process.pid : undefined;
    try {
      url = tail.url;
      const viewerStreamUrl = daemonStreamUrl ?? url;
      printLocalViewerHint(viewerStreamUrl, useJson);

      await openLocalUiIfRequested(flags.open, viewerStreamUrl);

      spotlightUrl = daemonIngestUrl ?? `${url}/stream`;
      // In a session, an app's URL names its process for `-q process:<name>`.
      const urlsFor = (name: string) =>
        daemonSession
          ? processSessionUrls(daemonSession, name)
          : { ingestUrl: spotlightUrl, dsn: undefined };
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
      const copyTo = joined?.otherServer && `${joined.otherServer}/stream`;
      /** Where an app sends, and its environment. */
      const envFor = async (name: string, own?: NamedCommand) => {
        const { ingestUrl, dsn } = urlsFor(name);
        const app = await buildAppEnv({
          ingestUrl,
          sessionDsn: dsn,
          commandSource,
          cwd: this.cwd,
          named: own,
          onEnvelope: (envelope) => {
            captures.get(name)?.observe(envelope);
            noteSender(name, envelope);
          },
          copyTo,
        });
        if (captureOutput) {
          // In JSON mode the app's output reaches no terminal.
          Object.assign(
            app.env,
            outputCaptureEnv(app.env, !useJson && isatty(1)),
          );
        }
        return { ...app, captureUrl: ingestUrl };
      };
      /** How an app that is a Compose command starts, over how others do. */
      const composeStart = async (
        name: string,
        env: AppCommand["env"],
      ): Promise<Partial<AppCommand>> => {
        const app = composeApps.get(name);
        if (!app) return {};
        const compose =
          app.project &&
          (await startCompose(
            app.project,
            (service) => urlsFor(service).ingestUrl,
            app.cwd,
            noteSender,
            copyTo,
          ));
        if (compose) composeFiles.push(compose);
        return {
          args: compose?.args ?? app.args,
          shell: false,
          stopGraceMs: COMPOSE_STOP_GRACE_MS,
          ...(compose && {
            env: { ...env, ...compose.env },
            dsnBlockedBy: compose.dsnBlockedBy,
            composeProject: app.project,
          }),
        };
      };
      if (shellCommands) {
        apps = await Promise.all(
          shellCommands.map(async (named) => {
            const app = await envFor(named.name, named);
            return {
              name: named.name,
              args: [named.command],
              shell: named.shell ?? true,
              cwd: named.cwd ?? this.cwd,
              ...app,
              endsRun: named.endsRun ?? "always",
              named,
              ...(await composeStart(named.name, app.env)),
            };
          }),
        );
      } else {
        const app = await envFor(SINGLE_COMMAND_NAME);
        const wrangler = await injectWranglerSpotlightBinding(
          args,
          app.env["SENTRY_SPOTLIGHT"] ?? spotlightUrl,
          this.cwd,
        );
        if (wrangler.injected) {
          logger.info(wranglerInjectedMessage());
          worker = true;
        }
        apps = [
          {
            name: SINGLE_COMMAND_NAME,
            args: wrangler.args,
            shell: false,
            cwd: this.cwd,
            ...app,
            endsRun: "always",
            ...(await composeStart(SINGLE_COMMAND_NAME, app.env)),
          },
        ];
      }
      for (const app of apps) {
        const after = app.named?.dependsOn?.map(({ name }) => name) ?? [];
        const folder = relative(this.cwd, app.cwd);
        logger.info(
          shellCommands
            ? `Starting ${bold(app.name)}${folder && ` in ${folder}${sep}`}${after.length > 0 ? ` after ${after.join(", ")}` : ""}: ${app.named?.command}`
            : `Starting: ${bold(app.args.join(" "))}`,
        );
      }
      dsnBlockedBy = apps.find((app) => app.dsnBlockedBy)?.dsnBlockedBy;
      const anyDsn = apps.some((app) => app.childDsn);
      logger.info(
        daemonSessionId
          ? `${anyDsn ? "SENTRY_SPOTLIGHT and SENTRY_DSN" : "SENTRY_SPOTLIGHT"} configured for session ${daemonSessionId}. Use ${sentry`local session view ${daemonSessionId} --json`} for its URL and DSN.`
          : `Receiving events at ${spotlightUrl}`,
      );
    } catch (err) {
      await removeComposeFiles();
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
    const prefixFor = createProcessPrefixes(apps.map(({ name }) => name));
    const outputFor = (name: string): ProcessOutput | undefined => {
      if (!piped || inBackground || (useJson && captureOutput)) {
        return;
      }
      // oxlint-disable-next-line sentry-cli/no-process-stdout-in-commands -- the app's own stdout, passed through
      const stdout = useJson ? process.stderr : process.stdout;
      if (apps.length === 1) {
        return { stdout, stderr: process.stderr };
      }
      const prefix = prefixFor(name);
      return {
        stdout: prefixLines(stdout, prefix),
        stderr: prefixLines(process.stderr, prefix),
      };
    };
    const procs: RunProcess[] = apps.map((app) => ({
      app,
      state: "starting",
      restarts: 0,
      output: outputFor(app.name),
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

    const pages = flags.verify
      ? createPageVisitor({
          ownUrls: [
            spotlightUrl,
            ...apps.map(({ env }) => env["SENTRY_SPOTLIGHT"]),
          ],
          hasSent: (name) => sent.get(name)?.telemetry === true,
        })
      : undefined;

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
    const crashReports: Promise<void>[] = [];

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
      if (failed && proc.capture && !stopping() && !proc.gaveUp) {
        crashReports.push(
          proc.capture.recordCrash(
            exit.signal
              ? `was killed by ${exit.signal}`
              : `exited with code ${exit.code}`,
          ),
        );
      }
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
        // It has no console to share, so each app would open a window.
        windowsHide: inBackground,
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
      proc.gaveUp = false;
      if (proc.capture) {
        proc.capture.attach(child, proc.output);
      } else if (proc.output) {
        child.stdout?.pipe(proc.output.stdout, { end: false });
        child.stderr?.pipe(proc.output.stderr, { end: false });
      }
      if (!app.composeProject) {
        pages?.watch(app.name, child);
      }
      child.on("close", (code, signal) =>
        onExit(proc, child, { code, signal }),
      );
      child.on("error", (err) => onError(proc, child, err));
      reportProcesses();
      startReadinessProbe(proc, child);
    };

    const startReadinessProbe = (proc: RunProcess, child: ChildProcess) => {
      const { name, named, env } = proc.app;
      const probe = named?.readinessProbe;
      proc.ready = false;
      if (!probe) {
        return;
      }
      proc.stopProbe = startProbe(probe, {
        env,
        shell: named.shell ?? true,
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
          proc.gaveUp = true;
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
        await gracefulKill(proc.child, ownGroup, proc.app.stopGraceMs);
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
    for (const { name, page, sources } of apps.flatMap(
      ({ composeProject }) => composeProject?.services ?? [],
    )) {
      if (page && sources.length > 0) {
        pages?.visit(name, page);
      }
    }
    processControl.restart = (name) => {
      const proc = procs.find(({ app }) => app.name === name);
      if (proc) {
        void restart(proc);
      }
    };
    const stopApps = () =>
      Promise.all(
        procs.flatMap(({ app, child }) =>
          child ? [gracefulKill(child, ownGroup, app.stopGraceMs)] : [],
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
      pages?.stop();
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
      await removeComposeFiles();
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
      await Promise.all(crashReports);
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
        await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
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
          worker,
          dsnBlockedBy,
          bridgeAddress: apps.find(({ composeProject }) => composeProject)
            ?.composeProject?.bridgeAddress,
          session: daemonSession?.label,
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
        session: daemonSession?.label,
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
  /** The DSN that sends to this run, if the app gets it as SENTRY_DSN. */
  childDsn: string | undefined;
  /** The variable that kept the app from getting one; see {@link dsnBlocker}. */
  dsnBlockedBy: string | undefined;
  endsRun: NonNullable<NamedCommand["endsRun"]>;
  /** The shell command it came from, with its dependencies and probe. */
  named?: NamedCommand;
  /** How long it gets to stop, when it needs more than most. */
  stopGraceMs?: number | undefined;
  /** What it starts, when that is Docker Compose with the run's variables. */
  composeProject?: ComposeProject | undefined;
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
  /** Whether the run stopped it, because its readiness probe kept failing. */
  gaveUp?: boolean;
  /** Whether its last readiness check passed. */
  ready?: boolean;
  stopProbe?: (() => void) | undefined;
  output: ProcessOutput | undefined;
  capture: OutputCapture | undefined;
};

/** A process as the run reports it to the daemon. */
function describeProcess(proc: RunProcess): LocalProcess {
  const running = proc.state === "running";
  return {
    name: proc.app.name,
    command: proc.app.named?.command ?? proc.app.args.join(" "),
    state: proc.state,
    pid: running ? proc.child?.pid : undefined,
    startedAt: proc.startedAt,
    restarts: proc.restarts,
    exitCode: proc.exit?.code ?? undefined,
    signal: proc.exit?.signal ?? undefined,
    ready: running
      ? !proc.app.named?.readinessProbe || proc.ready === true
      : proc.state === "exited" &&
        !processFailed(proc) &&
        !(proc.app.named?.readinessProbe && proc.ready !== true),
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
  /** The session label, or undefined for a run with its own receiver. */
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
    note = `no spans arrived${where}. Turn on tracing in each service${session === undefined ? "" : `, run any others with --session ${session}`}, and send a request that crosses them`;
  }
  throw new VerifyFailedError(
    timeout === undefined
      ? `Process exited before a trace linked two services: ${note}`
      : `Verification timed out after ${timeout}s: ${note}`,
  );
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
  {
    cwd,
    commandSource,
    named,
    composeProject,
  }: {
    cwd: string;
    commandSource: string;
    /** The named command that `args` holds as one shell command line, if any. */
    named: NamedCommand | undefined;
    composeProject: ComposeProject | undefined;
  },
): AsyncGenerator<never, void, unknown> {
  const isCompose = parseComposeCommand(args) !== undefined;
  const shell = named && !isCompose ? (named.shell ?? true) : false;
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
      addItemTypes(
        uncountedTypes,
        container.getParsedEnvelope()?.envelope[1] ?? [],
      );
    });
  });
  const connectedNote = (): string | undefined => {
    if (uncountedTypes.size === 0) {
      return;
    }
    const filters = [...activeFilters].map((f) => `-f ${f}`).join(" ");
    return `the SDK connected but sent only ${[...uncountedTypes].join(", ")}${filters ? ` (nothing matching ${filters})` : ""}`;
  };

  const { env: childEnv, dsnBlockedBy } = await buildAppEnv({
    ingestUrl: spotlightUrl,
    commandSource,
    cwd,
    named,
  });
  // A shell command line runs as is, as each app of a multi-command run does.
  const wrangler = shell
    ? { args, injected: false }
    : await injectWranglerSpotlightBinding(
        args,
        childEnv["SENTRY_SPOTLIGHT"] ?? spotlightUrl,
        cwd,
      );
  if (wrangler.injected) {
    logger.info(wranglerInjectedMessage());
  }

  const services =
    composeProject &&
    (await waitForServices(composeProject, activeFilters, cwd));
  const compose =
    composeProject &&
    (await startCompose(
      composeProject,
      () => spotlightUrl,
      cwd,
      services?.observe,
    ));
  // The services to hear from. Without any, the first event of the run counts.
  const awaited =
    compose && services && services.names.length > 0 ? services : undefined;
  if (awaited) {
    logger.info(`Waiting for an event from ${awaited.names.join(", ")}`);
  } else if (compose) {
    logger.info(
      "No service with your code mentions Sentry or OpenTelemetry, so any event counts",
    );
  }

  const pages = createPageVisitor({
    ownUrls: [spotlightUrl, childEnv["SENTRY_SPOTLIGHT"]],
    hasSent: (app) => awaited?.missing().includes(app) === false,
  });
  let child: ChildProcess;
  const useJson = flags.json;
  // Compose prints the ports of its containers, not those they get here.
  const piped = useJson || (flags["capture-output"] && !compose);
  // The shell passes no signal on, so its app gets its own group to stop.
  const ownGroup = shell
    ? process.platform !== "win32"
    : startsOwnProcessGroup();
  try {
    const [cmd = "", ...cmdArgs] = compose?.args ?? wrangler.args;
    const options = {
      cwd,
      env: {
        ...childEnv,
        ...compose?.env,
        ...(piped && outputCaptureEnv(childEnv, !useJson && isatty(1))),
      },
      stdio: childStdio(piped),
      detached: ownGroup,
    };
    child = shell
      ? spawn(cmd, [], { ...options, shell })
      : spawnUserCommand(cmd, cmdArgs, { ...options, resolveCwd: cwd });
    forwardChildOutput(child, useJson);
    if (!compose) {
      pages.watch(SINGLE_COMMAND_NAME, child);
    }
    for (const { name, page } of composeProject?.services ?? []) {
      if (page && awaited?.names.includes(name)) {
        pages.visit(name, page);
      }
    }
  } catch (err) {
    await compose?.cleanup();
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
    (awaited?.done ?? envelopeReceived).then(() => ({
      kind: "envelope" as const,
    })),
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

  pages.stop();
  // Before the stop: what a service sends while it shuts down came too late.
  const progress = awaited?.progress() ?? "";
  const pageHint = pages.hint(awaited?.missing() ?? [SINGLE_COMMAND_NAME]);
  // Clean up — keep signal handlers active during graceful kill
  try {
    await gracefulKill(
      child,
      ownGroup,
      isCompose ? COMPOSE_STOP_GRACE_MS : undefined,
    );
  } finally {
    await compose?.cleanup();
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

  if (awaited?.skippedNote) {
    logger.info(awaited.skippedNote);
  }
  switch (outcome.kind) {
    case "envelope": {
      logger.info(
        awaited
          ? `Setup verified — ${progress} to Sentry Local`
          : "Setup verified — your app is sending events to Sentry Local",
      );
      return;
    }
    case "timeout": {
      const connected = connectedNote();
      if (pageHint && (awaited || !(connected || wrangler.injected))) {
        logger.warn(pageHint);
      }
      if (awaited) {
        // The hint about the DSN is for a run where no SDK got through.
        if (progress.startsWith("nothing")) {
          logger.warn(dsnHint(compose?.dsnBlockedBy));
        }
        throw new VerifyFailedError(
          `Verification timed out after ${verifyTimeout}s: ${progress}`,
        );
      }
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
        logger.warn(dsnHint(compose ? compose.dsnBlockedBy : dsnBlockedBy));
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
        const connected = progress || connectedNote();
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
