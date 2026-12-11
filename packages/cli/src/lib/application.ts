/**
 * Build a Stricli application for a CLI route map.
 *
 * The `sentry` CLI (`app.ts`) and the `@sentry/mcp-server` bundle
 * (`mcp-server-app.ts`) run different route maps through the same runner
 * (`cli.ts`). Both get the same scanner settings, error text, and help
 * rendering from here. Building an application also registers its routes, so
 * library code (help, completions, list commands) sees the commands that are
 * actually available.
 */

import { isEnabled as isSentryEnabled } from "@sentry/node";
import {
  type Application,
  type ApplicationText,
  AliasNotFoundError,
  ArgumentScannerError,
  buildApplication,
  FlagNotFoundError,
  text_en,
  UnexpectedPositionalError,
  UnsatisfiedPositionalError,
} from "@stricli/core";
import type { SentryContext } from "../context.js";
import { getAppIdentity, sentry } from "./app-identity.js";
import {
  getCommandSuggestion,
  getSynonymSuggestionFromArgv,
} from "./command-suggestions.js";
import { CLI_VERSION } from "./constants.js";
import { redactCredentialText } from "./credential-redaction.js";
import { detectAgent } from "./detect-agent.js";
import { getEnv, withEnv } from "./env.js";
import { reportArgumentError, reportCliError } from "./error-reporting.js";
import {
  ApiError,
  AuthError,
  CliError,
  formatError,
  getExitCode,
  OutputError,
  PluralSubcommandError,
} from "./errors.js";
import { error as errorColor, warning } from "./formatters/colors.js";
import { stripAnsi } from "./formatters/plain-detect.js";
import { buildTopLevelFlags } from "./global-flags.js";
import { renderJsonHelp } from "./help.js";
import { isRouteMap, type RouteMap } from "./introspect.js";
import { type CliRoutes, setRoutes } from "./route-registry.js";
import { findV4Equivalent, type V4Run } from "./v3-equivalents.js";

/** A Stricli application over the CLI's context. */
export type CliApplication = Application<SentryContext>;

type ArgumentHintOptions = {
  readonly routesWithDefaultCommand: ReadonlySet<string>;
  readonly pluralAliases: Readonly<Record<string, string>>;
};

export type CliApplicationOptions = {
  /**
   * Plural route aliases mapped to their singular route, for the
   * "Did you mean" hint when an alias gets a subcommand.
   */
  readonly pluralAliases?: Readonly<Record<string, string>>;
};

/**
 * Route group names that have `defaultCommand` set.
 *
 * Derived from the route map — no manual list to maintain.
 * Used to detect the no-args case (`sentry issue` with no subcommand)
 * so we can show a usage hint instead of a confusing parse error.
 */
function findRoutesWithDefaultCommand(routes: CliRoutes): ReadonlySet<string> {
  return new Set(
    routes
      .getAllEntries()
      .filter(
        (e) =>
          isRouteMap(e.target as unknown) &&
          (e.target as unknown as RouteMap).getDefaultCommand?.(),
      )
      .map((e) => e.name.original),
  );
}

/**
 * Detect when the user typed a bare route group with no subcommand (e.g., `sentry issue`).
 *
 * With `defaultCommand: "view"` on route groups, Stricli routes to the view
 * command which then fails with UnsatisfiedPositionalError because no issue ID
 * was provided. Returns a usage hint string, or undefined if this isn't the
 * bare-route-group case.
 */
function detectBareRouteGroup(
  routesWithDefaultCommand: ReadonlySet<string>,
  ansiColor: boolean,
): string | undefined {
  const args = process.argv.slice(2);
  const nonFlags = args.filter((t) => !t.startsWith("-"));
  if (
    nonFlags.length <= 1 &&
    nonFlags[0] &&
    routesWithDefaultCommand.has(nonFlags[0])
  ) {
    const route = nonFlags[0];
    const { name } = getAppIdentity();
    const msg = `Usage: ${name} ${route} <command> [args]\nRun "${name} ${route} --help" to see available commands`;
    return ansiColor ? warning(msg) : msg;
  }
  return;
}

/**
 * The v4 command that {@link runWithV4Equivalent} runs in place of a v3 one.
 * `enabled` is set only while it runs the user's command, so library and MCP
 * calls, and the v4 command itself, keep the argument error.
 */
const v3Rerun: { enabled: boolean; pending: V4Run | undefined } = {
  enabled: false,
  pending: undefined,
};

/** Clear the pending v4 command, returning it. */
function takeV3Rerun(): V4Run | undefined {
  const { pending } = v3Rerun;
  v3Rerun.pending = undefined;
  return pending;
}

/**
 * The v4 command for v3 syntax that v4 rejects, such as a subcommand after a
 * plural alias (`sentry releases new 1.0` → `sentry release create 1.0`), a
 * v3 flag (`-o`, `--auth-token`), or a flag v4 dropped.
 *
 * Returns the warning and the command when {@link runWithV4Equivalent} can
 * run it, else a hint that names the command, which the argument error
 * keeps.
 */
function formatV4Equivalent(
  pluralAliases: Readonly<Record<string, string>>,
  exc: unknown,
  ansiColor: boolean,
  args: readonly string[] = process.argv.slice(2),
): { text: string; run?: V4Run; moved: boolean } | undefined {
  const equivalent = findV4Equivalent(args, {
    pluralAliases,
    extraPositional:
      exc instanceof UnexpectedPositionalError ||
      exc instanceof PluralSubcommandError,
  });
  if (!equivalent) {
    return;
  }
  const { commands, notes, run, moved } = equivalent;
  const noteLines = notes.map((note) => `Note: ${note}`);
  if (v3Rerun.enabled && run) {
    const warn =
      "Warning: this is sentry-cli v3 syntax, which a future release will stop accepting. Running:";
    const text = [
      commands.length === 1 ? `${warn} ${commands[0]}` : warn,
      ...(commands.length === 1 ? [] : commands.map((c) => `  ${c}`)),
      ...noteLines,
    ].join("\n");
    // Stricli wraps the message in bold red; reset before the warning color
    return {
      text: ansiColor ? `\x1B[39m\x1B[22m${warning(text)}` : text,
      run,
      moved,
    };
  }
  const lines =
    commands.length === 1
      ? [`Did you mean: ${commands[0]}`]
      : commands.length > 1
        ? ["Did you mean:", ...commands.map((command) => `  ${command}`)]
        : [];
  const hint = `\n${[...lines, ...noteLines].join("\n")}\n`;
  return { text: ansiColor ? warning(hint) : hint, moved };
}

/**
 * Run `argv` with `runners.run`. When v4 rejects it as sentry-cli v3 syntax
 * and {@link findV4Equivalent} builds the v4 commands for it, or `argv` runs
 * a top-level v3 command that moved under a v4 group (`upload-dif`), run those with
 * `runners.runV4` instead, in order, until one fails: the argument error
 * printed a warning naming them, not the error. The exit code is the last v4
 * command's.
 *
 * A v4 command can name a route `argv` didn't, such as `sourcemap` for
 * `sourcemaps upload`, so `runV4` must run it in an application that has
 * that route.
 *
 * @returns Whether it ran the v4 command
 */
export async function runWithV4Equivalent(
  argv: readonly string[],
  runners: {
    readonly run: (argv: string[]) => Promise<void>;
    readonly runV4: (argv: string[]) => Promise<void>;
  },
): Promise<boolean> {
  takeV3Rerun();
  v3Rerun.enabled = true;
  try {
    // v4 has no route for a moved command, so no argument error asks for it
    const moved = formatV4Equivalent({}, undefined, false, argv);
    if (moved?.moved && moved.run) {
      process.stderr.write(`${warning(moved.text)}\n`);
      v3Rerun.pending = moved.run;
    } else {
      await runners.run([...argv]);
    }
  } finally {
    v3Rerun.enabled = false;
  }
  const pending = takeV3Rerun();
  if (!pending) {
    return false;
  }
  process.exitCode = undefined;
  const env = { ...getEnv(), ...pending.env };
  const { inheritEnvTokenHost, scopeEnvTokenToBootHost } =
    await import("./env-token-host.js");
  if (pending.env["SENTRY_AUTH_TOKEN"] === undefined) {
    // A v3 --url must not re-scope a token it did not come with
    inheritEnvTokenHost(env);
  } else if (pending.env["SENTRY_URL"] === undefined) {
    // A v3 --auth-token is scoped as if it were set at startup
    scopeEnvTokenToBootHost(env);
  }
  // A token and URL both from argv: the copy scopes the token to that URL
  try {
    await withEnv(env, async () => {
      for (const command of pending.argvs) {
        // oxlint-disable-next-line no-await-in-loop -- each runs after the one before succeeds
        await runners.runV4([...command]);
        if (Number(process.exitCode ?? 0) !== 0) {
          break;
        }
      }
    });
  } catch (exc) {
    if (!pending.allowFailure) {
      throw exc;
    }
    process.stderr.write(`${errorColor("Error:")} ${formatError(exc)}\n`);
  }
  if (pending.allowFailure) {
    process.exitCode = 0;
  }
  return true;
}

/**
 * Format a CliError with a synonym suggestion when the user typed a known
 * synonym that was consumed as a positional arg by `defaultCommand: "view"`.
 *
 * Returns the formatted error string if a synonym match is found,
 * undefined otherwise. Skips Sentry capture for these known user mistakes.
 */
function formatSynonymError(
  exc: unknown,
  ansiColor: boolean,
): string | undefined {
  if (!(exc instanceof CliError)) {
    return;
  }
  const synonymHint = getSynonymSuggestionFromArgv();
  if (!synonymHint) {
    return;
  }
  const prefix = ansiColor ? errorColor("Error:") : "Error:";
  const tip = ansiColor
    ? warning(`Tip: ${synonymHint}`)
    : `Tip: ${synonymHint}`;
  return `${prefix} ${exc.format()}\n${tip}`;
}

/**
 * A line that asks an AI agent to tell us when the CLI was hard to use, or an
 * empty string. A failed command is where an agent learns that a flag, an
 * argument, or the help misled it, often after several tries, so every error
 * an agent sees carries it. People don't get it. It also needs feedback to be
 * deliverable: the `sentry` CLI has the command (the `sentry-mcp` bundle does
 * not), and `cli feedback` refuses to send while telemetry is off.
 */
function formatAgentFeedbackHint(ansiColor: boolean): string {
  if (
    getAppIdentity().name !== "sentry" ||
    !detectAgent() ||
    !isSentryEnabled()
  ) {
    return "";
  }
  const hint = `\nIf this took several tries or was hard to figure out, tell the Sentry CLI team why once you're done: ${sentry`cli feedback "<what you tried and what got in the way>"`}`;
  return ansiColor ? warning(hint) : hint;
}

function escapesToOuterMiddleware(exc: unknown): boolean {
  if (exc instanceof OutputError) {
    return true;
  }
  if (exc instanceof AuthError) {
    return exc.reason === "not_authenticated" || exc.reason === "expired";
  }
  return exc instanceof ApiError && (exc.status === 401 || exc.status === 403);
}

/** Message for an argument that failed to parse, with our hints. */
function formatArgumentError(
  options: ArgumentHintOptions,
  exc: unknown,
  ansiColor: boolean,
): string {
  // Case A: bare route group with no subcommand (e.g., `sentry issue`)
  if (exc instanceof UnsatisfiedPositionalError) {
    const bareHint = detectBareRouteGroup(
      options.routesWithDefaultCommand,
      ansiColor,
    );
    if (bareHint) {
      return bareHint;
    }
  }

  // v3 syntax: a plural alias with a subcommand, or a v3 flag
  if (
    exc instanceof UnexpectedPositionalError ||
    exc instanceof FlagNotFoundError ||
    exc instanceof AliasNotFoundError
  ) {
    const v4 = formatV4Equivalent(options.pluralAliases, exc, ansiColor);
    if (v4?.run) {
      // Stricli reports each bad argument; warn once
      const first = v3Rerun.pending === undefined;
      v3Rerun.pending = v4.run;
      return first ? v4.text : "";
    }
    if (v4) {
      return `${text_en.exceptionWhileParsingArguments(exc, ansiColor)}${v4.text}`;
    }
  }

  if (exc instanceof UnexpectedPositionalError) {
    // With defaultCommand: "view", unknown tokens like "metrics" fill the
    // positional slot, then extra args (e.g., CLI-AB) trigger this error.
    // Check if the first non-route token is a known synonym.
    const synonymHint = getSynonymSuggestionFromArgv();
    if (synonymHint) {
      const tip = ansiColor
        ? warning(`\nTip: ${synonymHint}`)
        : `\nTip: ${synonymHint}`;
      return `${text_en.exceptionWhileParsingArguments(exc, ansiColor)}${tip}`;
    }
  }

  return text_en.exceptionWhileParsingArguments(exc, ansiColor);
}

/**
 * Custom error formatting for CLI errors.
 *
 * - AuthError (not_authenticated): Re-thrown to allow auto-login flow in bin.ts
 * - Other CliError subclasses: Show clean user-friendly message without stack trace
 * - Other errors: Show stack trace for debugging unexpected issues
 */
function buildApplicationText(options: ArgumentHintOptions): ApplicationText {
  const customText: ApplicationText = {
    ...text_en,
    exceptionWhileParsingArguments: (
      exc: unknown,
      ansiColor: boolean,
    ): string => {
      // Stricli quotes the raw input, which may be a pasted auth token
      const message = redactCredentialText(
        formatArgumentError(options, exc, ansiColor),
      );
      // The v4 command runs instead: not an argument error
      if (v3Rerun.pending) {
        return message;
      }
      // Exit 252 never reaches reportCliError; record it for UX research
      reportArgumentError(exc, stripAnsi(message));
      return `${message}${formatAgentFeedbackHint(ansiColor)}`;
    },
    noCommandRegisteredForInput: ({
      input,
      corrections,
      ansiColor,
    }): string => {
      // Default error message from Stricli (e.g., "No command registered for `info`")
      const base = text_en.noCommandRegisteredForInput({
        input,
        corrections,
        ansiColor,
      });

      // Stricli wraps our return value in bold-red ANSI codes. Reset before
      // the hint's warning() color, as for the tip below.
      const agentHint = formatAgentFeedbackHint(ansiColor);
      const feedbackHint =
        ansiColor && agentHint ? `\x1B[39m\x1B[22m${agentHint}` : agentHint;

      // Check for known synonym suggestions on routes without defaultCommand
      // (e.g., `sentry cli info` → suggest `sentry auth status`).
      // Routes WITH defaultCommand won't reach here — their unknown tokens
      // are consumed as positional args and handled by Cases A/B/C above.
      const args = process.argv.slice(2);
      const nonFlags = args.filter((t) => !t.startsWith("-"));
      const routeContext = nonFlags[0] ?? "";
      const suggestion = getCommandSuggestion(routeContext, input);
      if (suggestion) {
        const hint = suggestion.explanation
          ? `${suggestion.explanation}: ${suggestion.command}`
          : suggestion.command;
        // Stricli wraps our return value in bold-red ANSI codes.
        // Reset before applying warning() color so the tip is yellow, not red.
        const formatted = ansiColor
          ? `\n\x1B[39m\x1B[22m${warning(`Tip: ${hint}`)}`
          : `\nTip: ${hint}`;
        return `${base}${formatted}${feedbackHint}`;
      }

      return `${base}${feedbackHint}`;
    },
    exceptionWhileRunningCommand: (
      exc: unknown,
      ansiColor: boolean,
    ): string => {
      // `boundArguments` positionals parse in the command wrapper, after
      // Stricli's scanner; their errors still read as argument errors
      if (exc instanceof ArgumentScannerError) {
        return customText.exceptionWhileParsingArguments(exc, ansiColor);
      }

      // These errors are handled outside Stricli: OutputError has already been
      // rendered, while auth errors may trigger login and a single retry.
      if (escapesToOuterMiddleware(exc)) {
        throw exc;
      }

      // A subcommand after a plural list alias (`releases propose-version`)
      // runs as the singular command, as a plural alias with a subcommand
      // and more arguments does (CLI-5VS)
      if (exc instanceof PluralSubcommandError) {
        const v4 = formatV4Equivalent(options.pluralAliases, exc, ansiColor);
        if (v4?.run) {
          v3Rerun.pending = v4.run;
          return v4.text;
        }
      }

      // Case C: With defaultCommand: "view", unknown tokens like "metrics" are
      // silently consumed as the positional arg. The view command fails at the
      // domain level (e.g., ResolutionError). Check argv for a known synonym
      // and show the suggestion — skip Sentry capture since these are known
      // user mistakes, not real errors.
      const feedbackHint = formatAgentFeedbackHint(ansiColor);
      const synonymResult = formatSynonymError(exc, ansiColor);
      if (synonymResult) {
        return `${redactCredentialText(synonymResult)}${feedbackHint}`;
      }

      // Report command errors to Sentry with stable fingerprinting. Stricli
      // catches exceptions and doesn't re-throw, so we must capture here to
      // get visibility into command failures. Silencing rules (OutputError,
      // expected AuthError, 401–499 ApiError) and fingerprint normalization
      // are enforced inside reportCliError. 400 Bad Request = CLI bug.
      reportCliError(exc);

      if (exc instanceof CliError) {
        const prefix = ansiColor ? errorColor("Error:") : "Error:";
        return `${prefix} ${formatError(exc)}${feedbackHint}`;
      }
      if (exc instanceof Error) {
        return `Unexpected error: ${redactCredentialText(exc.stack ?? exc.message)}${feedbackHint}`;
      }
      return `Unexpected error: ${formatError(exc)}${feedbackHint}`;
    },
  };
  return customText;
}

/**
 * Build the application for `routes`, named after the running program
 * ({@link getAppIdentity}), and register `routes` with the route registry.
 */
export function buildCliApplication(
  routes: CliRoutes,
  options: CliApplicationOptions = {},
): CliApplication {
  setRoutes(routes);
  const text = buildApplicationText({
    routesWithDefaultCommand: findRoutesWithDefaultCommand(routes),
    pluralAliases: options.pluralAliases ?? {},
  });
  return buildApplication(routes, {
    name: getAppIdentity().name,
    versionInfo: {
      currentVersion: CLI_VERSION,
    },
    scanner: {
      caseStyle: "allow-kebab-for-camel",
      // Allow `--` to stop flag parsing so wrapper commands (e.g.
      // `sentry monitor run <slug> -- <command>`) can pass through flags
      // like `-e` or `--verbose` to the wrapped command unambiguously.
      allowArgumentEscapeSequence: true,
      // Recognize global flags placed before the subcommand
      // (`sentry --verbose issue list`) at any route depth and forward them to
      // the leaf command, via our @stricli/core route-scanner patch. Derived
      // from GLOBAL_FLAGS so adding a global flag there is all that's needed.
      topLevelFlags: buildTopLevelFlags(),
    },
    determineExitCode: getExitCode,
    documentation: {
      // Pluggable help renderer (via our @stricli/core patch): render `--help
      // --json` as structured JSON through the same introspection path as
      // `sentry help --json`, instead of Stricli's text usage. Returns undefined
      // for non-JSON help so the built-in text output is unchanged. This replaces
      // the old argv `--help --json` → `help` command rewrite.
      renderHelp: ({ prefix, unprocessedInputs }) =>
        renderJsonHelp(prefix, unprocessedInputs),
    },
    localization: {
      loadText: () => text,
    },
  });
}
