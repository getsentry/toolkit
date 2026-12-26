/**
 * Command builder with telemetry, global flag injection, and output modes.
 *
 * Provides `buildCommand` — the standard command builder for all Sentry CLI
 * commands. It wraps Stricli's `buildCommand` with:
 *
 * 1. **Automatic flag/arg telemetry** — captures flag values and positional
 *    arguments as Sentry span context for observability.
 *
 * 2. **Hidden global logging flags** — injects `--log-level` and `--verbose`
 *    into every command's parameters. These are intercepted before the original
 *    `func` runs: the logger level is set, and the injected flags are stripped
 *    so the original function never sees them. If a command already defines its
 *    own `--verbose` flag (e.g. `api` uses it for HTTP output), the injected
 *    one is skipped and the command's own value is used for both purposes.
 *
 * 3. **Output mode injection** — when `output` has an {@link OutputConfig},
 *    `--json` and `--fields` flags are injected automatically. The command
 *    yields branded `CommandOutput` objects via {@link CommandOutput} and
 *    optionally returns a `{ hint }` footer via {@link CommandReturn}.
 *    Commands that define their own `json` flag keep theirs.
 *
 * ALL commands MUST use `buildCommand` from this module, NOT from
 * `@stricli/core`. Importing directly from Stricli silently bypasses
 * telemetry and global flag handling.
 *
 * ```
 * Correct:   import { buildCommand } from "../../lib/command.js";
 * Incorrect: import { buildCommand } from "@stricli/core";         // skips everything!
 * ```
 */

import {
  ArgumentScannerError,
  type Command,
  type CommandContext,
  buildCommand as stricliCommand,
  numberParser as stricliNumberParser,
} from "@stricli/core";
import type { GenericSchema } from "valibot";
import type { Writer } from "../types/index.js";
import { getInvocationCommand, sentry } from "./app-identity.js";
import { appendCacheHint, resolveRefreshFlag } from "./cache-hint.js";
import { type CommandExample, exampleSteps } from "./command-example.js";
import {
  choiceListParser,
  choiceParser,
  ORG_TARGET,
  parseProjectSlug,
  parseText,
  withCompletionTarget,
} from "./completion-target.js";
import { getAuthConfig, hasUsableStoredAccount } from "./db/auth.js";
import {
  isSqliteDriverMissing,
  MissingSqliteDriverError,
} from "./db/sqlite.js";
import { getEnv, markDryRun } from "./env.js";
import { AuthError, CliError, OutputError } from "./errors.js";
import { warning } from "./formatters/colors.js";
import { parseFieldsList } from "./formatters/json.js";
import {
  ClearScreen,
  CommandOutput,
  type CommandReturn,
  type CommandYield,
  formatSchemaForHelp,
  type HumanRenderer,
  type OutputConfig,
  renderCommandOutput,
  resolveRenderer,
  writeFooter,
} from "./formatters/output.js";
import { isPlainOutput } from "./formatters/plain-detect.js";
import { GLOBAL_FLAGS } from "./global-flags.js";
import { isHelpArgument } from "./help-argument.js";
import { setInteractivePromptsAllowed } from "./interactive-prompts.js";
import {
  LOG_LEVEL_NAMES,
  type LogLevelName,
  logger,
  parseLogLevel,
  setLogLevel,
} from "./logger.js";
import { enterCommand, isLocalTargetArgument } from "./local-server.js";
import {
  applyBoundPositionals,
  argumentsUsage,
  checkDestructive,
  orgArguments,
  rawPositional,
} from "./positional-parse.js";
import { setArgsContext, setFlagContext, withTracing } from "./telemetry.js";
import { applyTipsPreference } from "./tips.js";

/**
 * Parse a string input as a number.
 * Re-exported from Stricli for convenience.
 */
export const numberParser = stricliNumberParser;

/** Base flags type from Stricli */
type BaseFlags = Readonly<Partial<Record<string, unknown>>>;

/** Base args type from Stricli */
type BaseArgs = readonly unknown[];

/**
 * Type-erased Stricli builder arguments.
 *
 * At the `stricliCommand()` call site we've modified both `parameters`
 * (injected hidden flags) and `func` (wrapped with telemetry/output
 * logic), which breaks the original `FLAGS`/`ARGS` generic alignment
 * that Stricli's `CommandBuilderArguments` enforces via `NoInfer`.
 *
 * Rather than silencing with `as any`, we cast through `unknown` to
 * this type that matches Stricli's structural expectations while
 * erasing the generic constraints we can no longer satisfy.
 */
type StricliBuilderArgs<CONTEXT extends CommandContext> =
  import("@stricli/core").CommandBuilderArguments<BaseFlags, BaseArgs, CONTEXT>;

/**
 * Native Stricli documentation plus canonical examples for generated docs.
 * There is no `customUsage`: the usage line of a `boundArguments`
 * positional comes from its `args`, and Stricli renders the others itself.
 */
export type CommandDocumentation = Omit<
  StricliBuilderArgs<CommandContext>["docs"],
  "customUsage"
> & {
  readonly examples?: readonly CommandExample[];
};

/**
 * Command function type for Sentry CLI commands.
 *
 * ALL command functions are async generators. The framework iterates
 * each yielded value and renders it through the output config.
 *
 * - **Non-streaming**: yield a single `CommandOutput<T>`, optionally
 *   return `{ hint }` for a post-output footer.
 * - **Streaming**: each yield is rendered immediately. With `--json`, a
 *   command marked `streams` writes each yield on one line (JSONL) when
 *   stdout is not a TTY, and pretty-printed on a terminal. Other commands
 *   pretty-print every yield, so they yield one aggregate value when
 *   callers need one parseable JSON document.
 * - **Void**: return without yielding for early exits (e.g. `--web`).
 *
 * The return value (`CommandReturn`) is captured by the wrapper and
 * rendered after all yields are consumed. Hints live exclusively on
 * the return value — never on individual yields.
 *
 * `OUTPUT` is the data type of the command's {@link OutputConfig}; each
 * yielded {@link CommandOutput} must carry it.
 */
export type SentryCommandFunction<
  FLAGS extends BaseFlags,
  ARGS extends BaseArgs,
  CONTEXT extends CommandContext,
  OUTPUT,
> = (
  this: CONTEXT,
  flags: FLAGS,
  ...args: ARGS
  // void is required here — generators that don't return a value have implicit void return, which is distinct from undefined in TypeScript's type system
) => AsyncGenerator<CommandYield<OUTPUT>, CommandReturn | void, undefined>;

/**
 * Arguments for building a command with a local function.
 * This is the subset of Stricli's CommandBuilderArguments that we support.
 */
type LocalCommandBuilderArguments<
  FLAGS extends BaseFlags,
  ARGS extends BaseArgs,
  CONTEXT extends CommandContext,
  OUTPUT,
  SCHEMA extends GenericSchema,
  TRANSFORMED,
> = {
  readonly parameters?: Record<string, unknown>;
  readonly docs: CommandDocumentation;
  /**
   * `NoInfer` makes `OUTPUT` come from `output` alone, so a yield that
   * doesn't match the output config is an error instead of widening it.
   */
  readonly func: SentryCommandFunction<FLAGS, ARGS, CONTEXT, NoInfer<OUTPUT>>;
  /**
   * Output configuration — controls flag injection and auto-rendering.
   *
   * When provided, `--json` and `--fields` flags are injected automatically.
   * The command yields `new CommandOutput(data)` and the wrapper handles
   * JSON/human branching. Void yields are ignored.
   *
   * @example
   * ```ts
   * buildCommand({
   *   output: { human: formatUser },
   *   async *func() { yield new CommandOutput(user); },
   * })
   * ```
   */
  readonly output?: OutputConfig<OUTPUT, SCHEMA, TRANSFORMED> | undefined;
  /**
   * Whether the command requires authentication. Defaults to `true`.
   *
   * When `true` (the default), the command throws `AuthError("not_authenticated")`
   * before executing if no credentials exist at all (no token or refresh token
   * in the DB or env vars). Expired tokens with a valid refresh token pass the
   * guard — the API client handles silent refresh. The auto-auth middleware in
   * `cli.ts` catches the error and triggers the login flow.
   *
   * Set to `false` for commands that intentionally work without a token
   * (e.g. `auth login`, `auth logout`, `auth status`, `help`, `cli upgrade`).
   *
   * Set to `"dsn"` for commands that authenticate via a Sentry DSN instead of
   * a Bearer token (e.g. `event send`). These commands skip
   * the token guard and the `.sentryclirc` URL trust check entirely, since
   * DSN auth is fully independent of the user's logged-in session.
   */
  readonly auth?: boolean | "dsn";
  /**
   * Skip the `.sentryclirc` URL trust check. Defaults to `false`.
   *
   * Set to `true` for commands that establish or tear down host trust
   * (`auth login`, `auth logout`) — they must run even when a
   * repo-local `.sentryclirc` URL mismatches the current token — and
   * for commands that send nothing to Sentry (`init`).
   */
  readonly skipRcUrlCheck?: boolean;
  /**
   * Keep this command's input out of telemetry. Positional values, when
   * `args` is set, and the values of the named flags are sent as
   * `[REDACTED]`. For personal data and secrets, such as a signup's email,
   * name and emailed code.
   */
  readonly redactTelemetry?: {
    readonly args?: boolean;
    readonly flags?: readonly string[];
  };
  /**
   * Mark the command as destructive or irreversible. Defaults to `false`.
   *
   * Destructive commands are listed in the agent Safety Rules (generated from
   * this flag), so agents ask the user before running them, and their bound
   * target positionals refuse an auto-detected target.
   * `buildDeleteCommand` sets this automatically, and `check:destructive`
   * fails CI when a command that sends an HTTP DELETE lacks it. Set it
   * explicitly for irreversible operations that use other verbs (e.g.
   * `issue merge`, `trial start`).
   */
  readonly destructive?: boolean;
  /**
   * Mark the command as streaming until stopped: `true` when every run
   * streams (`log tail`), or `{ flag }` when passing that flag switches it
   * into streaming (`dashboard view --refresh`).
   *
   * With `--json`, a streaming run writes each yield on one line (JSONL)
   * when stdout is not a TTY.
   *
   * The library SDK returns an `AsyncIterable` for streaming invocations.
   * The SDK generator and `sdk.run()` both derive that from this marker
   * through `streaming-commands.ts`, so nothing else lists streaming
   * commands.
   */
  readonly streams?: true | { readonly flag: string };
  /**
   * Whether the command reads organization `@local`: the Sentry Local daemon
   * serves every route it calls (see `local-server.ts`). Any other command
   * refuses it before it sends a request, and shell completion offers
   * `@local/<session>` only for these.
   */
  readonly supportsLocal?: true;
};

// ---------------------------------------------------------------------------
// Global logging flags
// ---------------------------------------------------------------------------

/**
 * Parse a `--log-level` value in any case, such as `DEBUG`.
 *
 * @throws {Error} When the value is not a log level name
 */
function parseLogLevelName(value: string): LogLevelName {
  const name = value.trim().toLowerCase() as LogLevelName;
  if (!LOG_LEVEL_NAMES.includes(name)) {
    throw new Error(
      `Invalid log level: ${value}. Must be one of: ${LOG_LEVEL_NAMES.join(", ")}`,
    );
  }
  return name;
}

/**
 * Hidden `--log-level` flag injected into every command by {@link buildCommand}.
 *
 * Accepts one of the valid log level names, in any case. Hidden so it doesn't
 * clutter individual command `--help` output — it's documented at the CLI level.
 */
export const LOG_LEVEL_FLAG = {
  kind: "parsed" as const,
  parse: choiceParser(LOG_LEVEL_NAMES, parseLogLevelName),
  brief: "Set log verbosity level",
  optional: true as const,
  hidden: true as const,
} as const;

/**
 * Hidden `--verbose` flag injected into every command by {@link buildCommand}.
 * Equivalent to `--log-level debug`.
 */
export const VERBOSE_FLAG = {
  kind: "boolean" as const,
  brief: "Enable verbose (debug-level) logging output",
  default: false,
  hidden: true as const,
} as const;

// ---------------------------------------------------------------------------
// JSON output flags (injected when output config is present)
// ---------------------------------------------------------------------------

/**
 * `--json` flag injected by {@link buildCommand} when `output` config is set.
 * Outputs machine-readable JSON instead of human-readable text.
 */
export const JSON_FLAG = {
  kind: "boolean" as const,
  brief: "Output as JSON",
  default: false,
} as const;

/**
 * `--fields` flag injected by {@link buildCommand} when `output` config is set.
 *
 * Accepts a comma-separated list of field paths (dot-notation supported)
 * to include in JSON output. Reduces token consumption for agent workflows.
 *
 * The raw string is **pre-parsed** into a `string[]` by the wrapper before
 * the command's `func` receives it. Commands should declare their flags type
 * as `fields?: string[]` (not `string`).
 *
 * Only meaningful when `--json` is also set — silently ignored otherwise.
 */
export const FIELDS_FLAG = {
  kind: "parsed" as const,
  parse: parseText,
  brief:
    "Comma-separated fields to include in JSON output (dot.notation supported)",
  optional: true as const,
} as const;

// ---------------------------------------------------------------------------
// Hidden org/project compat flags (LLM error recovery)
// ---------------------------------------------------------------------------

/**
 * Hidden `--org` flag injected into every command by {@link buildCommand}.
 *
 * Backward-compatibility shim for the older `sentry-cli` that accepted
 * `--org` on every command. LLMs trained on the old CLI generate this flag.
 * The value is written to `SENTRY_ORG` so the existing resolution chain
 * in `resolve-target.ts` picks it up at priority #2 (env vars).
 */
const ORG_FLAG = {
  kind: "parsed" as const,
  parse: withCompletionTarget(ORG_TARGET, (input: string) => input),
  brief: "Organization slug",
  optional: true as const,
  hidden: true as const,
} as const;

/**
 * Hidden `--project` flag injected into every command by {@link buildCommand}.
 *
 * Same backward-compatibility shim as `--org`. Written to `SENTRY_PROJECT`
 * before the command's `func` runs.
 */
const PROJECT_FLAG = {
  kind: "parsed" as const,
  parse: parseProjectSlug,
  brief: "Project slug",
  optional: true as const,
  hidden: true as const,
} as const;

/** The flag key for the injected --log-level flag (always stripped) */
const LOG_LEVEL_KEY = "log-level";

/**
 * Apply logging flags parsed by Stricli.
 *
 * `--log-level` takes priority over `--verbose`. If neither is specified,
 * the level is left as-is (env var or default).
 *
 * @param logLevel - Value of the `--log-level` flag, if provided
 * @param verbose - Value of the `--verbose` flag
 */
export function applyLoggingFlags(
  logLevel: LogLevelName | undefined,
  verbose: boolean,
): void {
  if (logLevel) {
    setLogLevel(parseLogLevel(logLevel));
  } else if (verbose) {
    setLogLevel(parseLogLevel("debug"));
  }
}

const orgProjectLog = logger.withTag("compat-flags");

/**
 * Write `--org` / `--project` flag values to environment variables.
 *
 * Called by the {@link buildCommand} wrapper before the command's `func()`
 * runs. The values are written to `SENTRY_ORG` and `SENTRY_PROJECT` so
 * the existing resolution chain in `resolve-target.ts` picks them up at
 * priority #2 (env vars). Overwrites existing env vars because explicit
 * CLI flags are highest-priority user intent.
 *
 * Empty and whitespace-only values are treated as "not provided" — they
 * fall through to the rest of the resolution chain rather than overwriting
 * a real pre-existing env var with garbage. This matters for LLM-generated
 * commands that occasionally emit `--org ""` or stray whitespace.
 *
 * Skipped when the command defines its own `--org` / `--project` flag
 * (e.g., `release create --project`) — those are passed through to `func()`.
 */
export function applyOrgProjectFlags(
  org: string | undefined,
  project: string | undefined,
  commandOwnsOrg: boolean,
  commandOwnsProject: boolean,
): void {
  const env = getEnv();
  const orgTrimmed = commandOwnsOrg ? undefined : org?.trim();
  const projectTrimmed = commandOwnsProject ? undefined : project?.trim();
  if (orgTrimmed) {
    orgProjectLog.debug(`--org flag → SENTRY_ORG=${orgTrimmed}`);
    env["SENTRY_ORG"] = orgTrimmed;
  }
  if (projectTrimmed) {
    orgProjectLog.debug(`--project flag → SENTRY_PROJECT=${projectTrimmed}`);
    env["SENTRY_PROJECT"] = projectTrimmed;
  }
}

// ---------------------------------------------------------------------------
// buildCommand — the single entry point for all Sentry CLI commands
// ---------------------------------------------------------------------------

/**
 * Build a Sentry CLI command with telemetry, global flags, and output modes.
 *
 * This is the **only** command builder that should be used. It:
 * 1. Injects hidden `--log-level` and `--verbose` flags into the parameters
 * 2. Intercepts them before the original `func` runs to call `setLogLevel()`
 * 3. Strips injected flags so the original function never sees them
 * 4. Captures flag values and positional arguments as Sentry telemetry context
 * 5. When `output` has an {@link OutputConfig}, injects `--json` and `--fields`
 *    flags, pre-parses `--fields`, and auto-renders the command's `{ data }` return
 * 6. Enforces authentication by default — throws `AuthError("not_authenticated")`
 *    before the command runs if no credentials exist at all (expired tokens with
 *    a refresh token pass through so the API client can silently refresh). Opt out with `auth: false`
 *    for commands that intentionally work without a token (e.g. `auth login`, `help`)
 *
 * When a command already defines its own `verbose` flag (e.g. the `api` command
 * uses `--verbose` for HTTP request/response output), the injected `VERBOSE_FLAG`
 * is skipped. The command's own `verbose` value is still used for log-level
 * side-effects, and it is **not** stripped — the original func receives it as usual.
 *
 * Similarly, when a command already defines its own `json` flag (e.g. for
 * custom brief text), the injected `JSON_FLAG` is skipped. `--fields` is
 * always injected when `output: { human: ... }` regardless.
 *
 * Flag keys use kebab-case because Stricli uses the literal object key as
 * the CLI flag name (e.g. `"log-level"` → `--log-level`).
 *
 * @param builderArgs - Same shape as Stricli's buildCommand arguments,
 *   plus an optional `output` mode
 * @returns A fully-wrapped Stricli Command
 */

/**
 * Build the `--fields` flag definition, enriched with available field names
 * when a schema is registered on the output config. Its values complete
 * every field path of the schema, one list item at a time.
 */
// oxlint-disable-next-line typescript/no-explicit-any -- OutputConfig type is erased at the builder level
function buildFieldsFlag(outputConfig?: OutputConfig<any>) {
  const schema = outputConfig?.schema;
  if (!schema?.fields.length) {
    return FIELDS_FLAG;
  }
  const fieldNames = schema.fields.map((f) => f.name).join(", ");
  return {
    ...FIELDS_FLAG,
    parse: choiceListParser(schema.paths),
    brief: `${FIELDS_FLAG.brief}. Available: ${fieldNames}`,
  };
}

/**
 * Enrich command docs with a JSON fields section when a schema is registered.
 * Appends available field names and types to `fullDescription` so they appear
 * in Stricli's `--help` output.
 */
function enrichDocsWithSchema(
  docs: CommandDocumentation,
  // oxlint-disable-next-line typescript/no-explicit-any -- OutputConfig type is erased at the builder level
  outputConfig?: OutputConfig<any>,
): CommandDocumentation {
  const schemaFields = outputConfig?.schema?.fields;
  if (!schemaFields?.length) {
    return docs;
  }
  const jsonFieldsDoc = formatSchemaForHelp(schemaFields);
  const baseFull = docs.fullDescription ?? docs.brief;
  return {
    ...docs,
    fullDescription: `${baseFull}\n\n${jsonFieldsDoc}`,
  };
}

/** Render command-owned examples in native help without exposing custom fields to Stricli. */
function prepareNativeDocs(
  docs: CommandDocumentation,
): StricliBuilderArgs<CommandContext>["docs"] {
  const { examples, ...nativeDocs } = docs;
  if (!examples?.length) {
    return nativeDocs;
  }
  const rendered = examples
    .map((example) => {
      const steps = exampleSteps(example, getInvocationCommand());
      return steps.length === 1
        ? `  ${steps[0]} # ${example.description}`
        : [`  # ${example.description}`, ...steps.map((s) => `  ${s}`)].join(
            "\n",
          );
    })
    .join("\n");
  return {
    ...nativeDocs,
    fullDescription: `${nativeDocs.fullDescription ?? nativeDocs.brief}\n\nExamples:\n${rendered}`,
  };
}

/**
 * Global flag defaults keyed by flag name.
 * Used by {@link mergeGlobalFlags} to inject flags when the command
 * doesn't define its own.
 */
const GLOBAL_FLAG_DEFAULTS: Record<string, unknown> = {
  [LOG_LEVEL_KEY]: LOG_LEVEL_FLAG,
  verbose: VERBOSE_FLAG,
  org: ORG_FLAG,
  project: PROJECT_FLAG,
};

/** Flags that are always stripped (command never sees them). */
const ALWAYS_STRIP = new Set([LOG_LEVEL_KEY]);

/**
 * The running command's path without the program name, such as `trace list`,
 * from its context. Only tests run a command without one.
 */
function commandPath(context: unknown): string | undefined {
  const prefix = (context as { commandPrefix?: readonly string[] } | undefined)
    ?.commandPrefix;
  return prefix?.slice(1).join(" ");
}

/**
 * Merge global flags into a command's existing flags.
 *
 * For each global flag, if the command doesn't already define it, the
 * default shape is injected and its key is added to the returned
 * `stripKeys` set (so the wrapper strips it before calling `func`).
 *
 * @returns The merged flags, ownership booleans, and keys to strip.
 */
function mergeGlobalFlags(
  existingFlags: Record<string, unknown>,
  // oxlint-disable-next-line typescript/no-explicit-any -- OutputConfig type is erased at the builder level
  outputConfig?: OutputConfig<any>,
): {
  mergedFlags: Record<string, unknown>;
  commandOwnsOrg: boolean;
  commandOwnsProject: boolean;
  stripKeys: Set<string>;
} {
  const commandOwnsJson = "json" in existingFlags;
  const commandOwnsOrg = "org" in existingFlags;
  const commandOwnsProject = "project" in existingFlags;

  const mergedFlags: Record<string, unknown> = { ...existingFlags };
  const stripKeys = new Set<string>(ALWAYS_STRIP);

  for (const [name, shape] of Object.entries(GLOBAL_FLAG_DEFAULTS)) {
    if (!(name in existingFlags)) {
      mergedFlags[name] = shape;
      stripKeys.add(name);
    }
  }

  // Inject --json and --fields when output config is set
  if (outputConfig) {
    if (!commandOwnsJson) {
      mergedFlags["json"] = JSON_FLAG;
    }
    mergedFlags["fields"] = buildFieldsFlag(outputConfig);
  }

  return {
    mergedFlags,
    commandOwnsOrg,
    commandOwnsProject,
    stripKeys,
  };
}

export function buildCommand<
  const FLAGS extends BaseFlags = NonNullable<unknown>,
  const ARGS extends BaseArgs = [],
  const CONTEXT extends CommandContext = CommandContext,
  OUTPUT = never,
  SCHEMA extends GenericSchema = GenericSchema,
  TRANSFORMED = unknown,
>(
  builderArgs: LocalCommandBuilderArguments<
    FLAGS,
    ARGS,
    CONTEXT,
    OUTPUT,
    SCHEMA,
    TRANSFORMED
  >,
): Command<CONTEXT> {
  const originalFunc = builderArgs.func;
  // The wrapper renders whatever the generator yields; the builder
  // signature already tied the yields to this config.
  // oxlint-disable-next-line typescript/no-explicit-any -- OutputConfig<T>.human is contravariant in T, so the erased config can't be OutputConfig<unknown>
  const outputConfig: OutputConfig<any> | undefined = builderArgs.output;
  const requiresAuth = builderArgs.auth !== false && builderArgs.auth !== "dsn";
  const skipRcUrlCheck =
    builderArgs.skipRcUrlCheck === true || builderArgs.auth === "dsn";
  const redactArgs = builderArgs.redactTelemetry?.args === true;
  const redactedFlags = new Set(builderArgs.redactTelemetry?.flags);

  // Merge global flags into the command's flag definitions.
  const existingParams = builderArgs.parameters ?? {};
  const existingFlags = (existingParams["flags"] ?? {}) as Record<
    string,
    unknown
  >;

  const { mergedFlags, commandOwnsOrg, commandOwnsProject, stripKeys } =
    mergeGlobalFlags(existingFlags, outputConfig);

  const enrichedDocs = enrichDocsWithSchema(
    prepareNativeDocs(builderArgs.docs),
    outputConfig,
  );
  // Stricli renders an array positional as `<placeholder>...`, so it gets
  // the usage line of a `boundArguments` positional from its `args`
  const usage = argumentsUsage(existingParams["positional"]);
  const nativeDocs = usage
    ? { ...enrichedDocs, customUsage: [usage] }
    : enrichedDocs;

  // Inject short aliases for global flags (e.g., -v → --verbose).
  // Derived from the shared GLOBAL_FLAGS definition so adding a new
  // global flag with a short alias automatically propagates here.
  const existingAliases = (existingParams["aliases"] ?? {}) as Record<
    string,
    unknown
  >;
  const mergedAliases: Record<string, unknown> = { ...existingAliases };
  for (const gf of GLOBAL_FLAGS) {
    if (gf.short && !(gf.name in existingFlags || gf.short in mergedAliases)) {
      mergedAliases[gf.short] = gf.name;
    }
  }

  const mergedParams = {
    ...existingParams,
    flags: mergedFlags,
    aliases: mergedAliases,
  };

  // Derive the cache-hint refresh flag from the final parameters so the
  // footer can never name a flag the command binds to something else.
  const refreshFlag = resolveRefreshFlag(mergedFlags, mergedAliases);

  /**
   * If the yielded value is a {@link CommandOutput}, render it via
   * the output config. Void/undefined/Error/other values are ignored.
   */
  /** Pending clear-screen — set by ClearScreen token, consumed by next render. */
  let pendingClear = false;

  /** Whether this run streams until stopped, per the `streams` marker. */
  function isStreaming(flags: Record<string, unknown>): boolean {
    const { streams } = builderArgs;
    return streams === true || Boolean(streams && flags[streams.flag]);
  }

  function handleYieldedValue(
    stdout: Writer,
    value: unknown,
    flags: Record<string, unknown>,
    // oxlint-disable-next-line typescript/no-explicit-any -- Renderer type mirrors erased OutputConfig<T>
    renderer?: HumanRenderer<any>,
  ): void {
    // ClearScreen token: defer until next render to avoid flash
    if (value instanceof ClearScreen) {
      if (!(isPlainOutput() || flags["json"])) {
        pendingClear = true;
      }
      return;
    }

    if (!(outputConfig && renderer && value instanceof CommandOutput)) {
      return;
    }

    renderCommandOutput(stdout, value.data, outputConfig, renderer, {
      json: Boolean(flags["json"]),
      fields: flags["fields"] as string[] | undefined,
      jsonLines: isStreaming(flags) && !stdout.isTTY,
      clearPrefix: pendingClear ? "\x1b[H\x1b[J" : undefined,
    });
    pendingClear = false;
  }

  /**
   * Strip injected flags from the raw Stricli-parsed flags object.
   * Global flags we injected (tracked in `stripKeys` from
   * {@link mergeGlobalFlags}) are removed. --fields is pre-parsed from
   * comma-string to string[] when output: { human: ... }.
   */
  function cleanRawFlags(
    raw: Record<string, unknown>,
  ): Record<string, unknown> {
    const clean: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(raw)) {
      if (stripKeys.has(key)) {
        continue;
      }
      clean[key] = value;
    }
    if (outputConfig && typeof clean["fields"] === "string") {
      clean["fields"] = parseFieldsList(clean["fields"]);
    }
    return clean;
  }

  /**
   * Write post-generator output: either the renderer's `finalize()` result
   * or the default `writeFooter(hint)`. Suppressed in JSON mode.
   *
   * The hint is for a person at a terminal. When stdout is not a TTY, a
   * script is reading it (`$(sentry release propose-version)`), so the hint
   * goes to stderr and stdout keeps only the command's output. The renderer
   * still finalizes on stdout, so a streaming table gets its footer.
   * getsentry/toolkit#2531
   */
  function writeFinalization(
    stdout: Writer,
    stderr: Writer,
    hint: string | undefined,
    json: unknown,
    // oxlint-disable-next-line typescript/no-explicit-any -- Renderer type mirrors erased OutputConfig<T>
    renderer?: HumanRenderer<any>,
  ): void {
    if (json) {
      return;
    }
    const stdoutHint = hint && stdout.isTTY ? hint : undefined;
    if (renderer?.finalize) {
      const text = renderer.finalize(stdoutHint);
      if (text) {
        stdout.write(text);
      }
    } else if (stdoutHint) {
      writeFooter(stdout, stdoutHint);
    }
    if (hint && !stdoutHint) {
      writeFooter(stderr, hint);
    }
  }

  /**
   * When a command throws a {@link CliError} and a positional arg was
   * `"help"`, `"--h"`, or `"-help"`, the user likely intended `--help`.
   * Show the command's help instead of the confusing error.
   *
   * Only fires as **error recovery** — if the command succeeds with a
   * legitimate value like a project named "help", this never runs.
   *
   * Catches all {@link CliError} subtypes (AuthError, ResolutionError,
   * ValidationError, ContextError, etc.) because any failure with "help"
   * as input strongly signals the user wanted `--help`. For example,
   * `sentry issue list help` may throw AuthError (not logged in) before
   * ever reaching project resolution.
   *
   * {@link OutputError} is excluded — it carries legitimate data to render
   * (the "HTTP 404 body" pattern) and must fall through to `handleOutputError`.
   *
   * @returns `true` if help was shown and the error was recovered
   */
  async function maybeRecoverWithHelp(
    err: unknown,
    stdout: Writer,
    ctx: {
      commandPrefix?: readonly string[];
      directInvoke?: boolean;
      stderr: Writer;
    },
    args: unknown[],
  ): Promise<boolean> {
    const recoverable =
      (err instanceof CliError && !(err instanceof OutputError)) ||
      err instanceof ArgumentScannerError;
    if (!recoverable) {
      return false;
    }
    if (!args.flatMap(rawPositional).some(isHelpArgument)) {
      return false;
    }
    if (!ctx.commandPrefix || ctx.directInvoke) {
      return false;
    }
    const pathSegments = ctx.commandPrefix.slice(1); // strip "sentry" prefix
    // Dynamic import to avoid circular: command.ts → help.ts → app.ts → commands → command.ts
    const { introspectCommand, formatHelpHuman } = await import("./help.js");
    const result = introspectCommand(pathSegments);
    if ("error" in result) {
      return false;
    }
    ctx.stderr.write(
      warning(
        `Tip: use --help for help (e.g., ${sentry`${pathSegments.join(" ")} --help`})\n\n`,
      ),
    );
    stdout.write(`${formatHelpHuman(result)}\n`);
    return true;
  }

  // Wrap func to intercept logging flags, capture telemetry, then call original.
  // The wrapper is an async function that iterates the generator returned by func.
  // Central framework wrapper — flag cleanup, env-based JSON, output rendering, and error handling are all tightly coupled.
  const wrappedFunc = async function (
    this: CONTEXT,
    flags: Record<string, unknown>,
    ...positionalArgs: unknown[]
  ) {
    // Before the arguments are parsed: a command that doesn't read `@local`
    // may not accept it as a target either, and fails with one clear error
    enterCommand(builderArgs.supportsLocal ? undefined : commandPath(this), [
      ...orgArguments(positionalArgs, existingParams["positional"]),
      flags["org"],
    ]);

    // Callers that skip Stricli's scanner (SDK invoke, tests) pass raw
    // strings, and omitted optional positionals are undefined; give bound
    // positionals the value Stricli would. `boundArguments` positionals are
    // parsed here for every caller.
    let args: unknown[];
    let argumentError: ArgumentScannerError | undefined;
    try {
      args = applyBoundPositionals(
        positionalArgs,
        existingParams["positional"],
        this,
      );
    } catch (error) {
      // Next to a `help` argument, fail where it can turn into the help
      if (
        !(
          error instanceof ArgumentScannerError &&
          positionalArgs.some(isHelpArgument)
        )
      ) {
        throw error;
      }
      argumentError = error;
      args = positionalArgs;
    }

    applyLoggingFlags(
      flags[LOG_LEVEL_KEY] as LogLevelName | undefined,
      flags["verbose"] as boolean,
    );

    // Map --org / --project compat flags to env vars before anything
    // else reads them (auth guard, org/project resolution, etc.)
    applyOrgProjectFlags(
      flags["org"] as string | undefined,
      flags["project"] as string | undefined,
      commandOwnsOrg,
      commandOwnsProject,
    );

    const cleanFlags = cleanRawFlags(flags);
    setFlagContext(cleanFlags, redactedFlags);
    if (args.length > 0) {
      setArgsContext(
        redactArgs ? args.map(() => "[REDACTED]") : args.flatMap(rawPositional),
      );
    }

    // Environment-based JSON mode (used by library entry point)
    if (outputConfig && !cleanFlags["json"]) {
      const env = (this as unknown as { env?: NodeJS.ProcessEnv }).env;
      if (env?.["SENTRY_OUTPUT_FORMAT"] === "json") {
        cleanFlags["json"] = true;
      }
    }

    if (cleanFlags["dry-run"] === true) {
      markDryRun();
    }

    // Suppress prompts when parsed command flags require unattended or
    // machine-readable execution. Using parsed flags avoids confusing aliases
    // such as list command `-n` (limit) with `sentry api`'s `-n` (dry-run).
    setInteractivePromptsAllowed(
      !(
        cleanFlags["json"] === true ||
        cleanFlags["yes"] === true ||
        cleanFlags["dry-run"] === true
      ),
    );

    const { stdout, stderr } = this as unknown as {
      stdout: Writer;
      stderr: Writer;
    };

    // Reset per-invocation state
    pendingClear = false;

    // Resolve the human renderer once per invocation. Factory creates
    // fresh per-invocation state for streaming commands.
    const renderer = outputConfig
      ? resolveRenderer(outputConfig.human)
      : undefined;

    // OutputError handler: render data through the output system, then
    // re-throw so the exit code propagates. Stricli's
    // exceptionWhileRunningCommand intercepts OutputError and re-throws
    // it without formatting, so both bin.ts and index.ts can set
    // exitCode from the caught error.
    const handleOutputError = (err: unknown): never => {
      if (err instanceof OutputError && outputConfig) {
        // Only render if there's actual data to show
        if (err.data !== null && err.data !== undefined) {
          handleYieldedValue(
            stdout,
            new CommandOutput(err.data),
            cleanFlags,
            renderer,
          );
        }
        throw err;
      }
      throw err;
    };

    // Iterate the generator using manual .next() instead of for-await-of
    // so we can capture the return value (done: true result). The return
    // value carries the final `hint` — for-await-of discards it.
    //
    // Auth guard is inside the try block so that maybeRecoverWithHelp can
    // intercept the AuthError when "help" appears as a positional arg (e.g.
    // `sentry issue list help`). Without this, the auth prompt would fire
    // before the help-recovery path could show the command's help text.
    try {
      if (argumentError) {
        throw argumentError;
      }

      // A usable stored account defers the check: the command's target may
      // select it even when the account in effect is logged out. A
      // `@local/...` target needs no login (lib/local-server.ts), in any
      // position: `trace view <id> @local/<session>` is accepted too.
      if (
        requiresAuth &&
        !getAuthConfig() &&
        !hasUsableStoredAccount() &&
        !args.flatMap(rawPositional).some(isLocalTargetArgument)
      ) {
        // Without a SQLite driver a stored login can't be read, and logging
        // in can't save one, so say why instead of offering a login.
        if (isSqliteDriverMissing()) {
          throw new MissingSqliteDriverError(
            "Not authenticated, and the Sentry CLI can't read a stored login",
          );
        }
        throw new AuthError("not_authenticated");
      }

      // Validate rc-sourced URL against the active token's host. Deferred
      // to here (instead of boot) so commands can opt out via skipRcUrlCheck.
      if (!skipRcUrlCheck && "cwd" in this) {
        const { assertRcUrlTrusted } = await import("./sentryclirc.js");
        await assertRcUrlTrusted(this.cwd as string);
      }

      // Bound target positionals of destructive commands refuse to
      // auto-detect, whether `func` reads `parsed` or `resolved`
      if (builderArgs.destructive) {
        checkDestructive(args);
      }

      // Execution phase: core command logic, API calls, org/project resolution
      const returned = await withTracing(
        "exec",
        "cli.command.exec",
        async () => {
          const generator = originalFunc.call(
            this,
            cleanFlags as FLAGS,
            ...(args as unknown as ARGS),
          );
          let result = await generator.next();
          while (!result.done) {
            handleYieldedValue(stdout, result.value, cleanFlags, renderer);
            // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
            result = await generator.next();
          }
          return result.value as CommandReturn | undefined;
        },
      );

      // Render phase: output finalization.
      // Append cache-age hint automatically so every command gets
      // "cached · 3m ago · use <refreshFlag> to refresh" when data was cached.
      // Skip bare `return;` paths (e.g. `--web` which opens a browser
      // without yielding) — no rendered output should mean no footer.
      // `Tip:` text is stripped first when tips are disabled
      // (`sentry cli defaults tips off` / SENTRY_DISABLE_TIPS); other
      // notices and the cache-age staleness indicator are kept.
      const finalHint = returned
        ? appendCacheHint(applyTipsPreference(returned.hint), refreshFlag)
        : undefined;
      await withTracing("render", "cli.command.render", () => {
        writeFinalization(
          stdout,
          stderr,
          finalHint,
          cleanFlags["json"],
          renderer,
        );
      });
    } catch (err) {
      // Finalize before error handling to close streaming state
      // (e.g., table footer). No hint since the generator didn't
      // complete. Only in human mode — JSON must not be corrupted.
      if (!cleanFlags["json"]) {
        writeFinalization(stdout, stderr, undefined, false, renderer);
      }

      // If a positional arg was "help" and the command failed with a
      // resolution/validation error, the user likely meant --help.
      // Show help as recovery instead of the confusing error.
      const recovered = await maybeRecoverWithHelp(
        err,
        stdout,
        this as unknown as {
          commandPrefix?: readonly string[];
          stderr: Writer;
        },
        args,
      );
      if (recovered) {
        return;
      }

      handleOutputError(err);
    }
  };

  // Build the command with the wrapped function via Stricli.
  // The cast is necessary because we modify both `parameters` (injecting
  // hidden flags) and `func` (wrapping with telemetry/output logic),
  // which breaks the original FLAGS/ARGS type alignment that Stricli's
  // `CommandBuilderArguments` enforces via `NoInfer`.
  const cmd = stricliCommand({
    ...builderArgs,
    docs: nativeDocs,
    parameters: mergedParams,
    func: wrappedFunc,
  } as unknown as StricliBuilderArgs<CONTEXT>);

  // Stricli does not expose customUsage on the built command. Keep the
  // usage line for introspection consumers.
  if (usage) {
    (cmd as unknown as Record<string, unknown>)["__primaryUsage"] = usage;
  }
  // Stricli's copy also holds the JSON fields and examples, for `--help`.
  if (builderArgs.docs.fullDescription) {
    (cmd as unknown as Record<string, unknown>)["__fullDescription"] =
      builderArgs.docs.fullDescription;
  }
  if (builderArgs.docs.examples?.length) {
    (cmd as unknown as Record<string, unknown>)["__examples"] =
      builderArgs.docs.examples;
  }
  if (builderArgs.destructive) {
    (cmd as unknown as Record<string, unknown>)["__destructive"] = true;
  }
  if (builderArgs.supportsLocal) {
    (cmd as unknown as Record<string, unknown>)["__supportsLocal"] = true;
  }
  if (builderArgs.streams) {
    (cmd as unknown as Record<string, unknown>)["__streams"] =
      builderArgs.streams;
  }

  // Attach the JSON fields to the built command as a non-standard property.
  // introspect.ts reads this to populate CommandInfo.jsonFields for help
  // output and SKILL.md generation.
  if (outputConfig?.schema) {
    (cmd as unknown as Record<string, unknown>)["__jsonFields"] =
      outputConfig.schema.fields;
    // The typed SDK generator wraps the schema's item type in this shape
    if (outputConfig.schema.shape) {
      (cmd as unknown as Record<string, unknown>)["__jsonShape"] =
        outputConfig.schema.shape;
    }
  }

  // Expose the unwrapped generator for internal dispatchers (e.g. bare
  // `sentry auth`) that must run a subcommand without re-entering the
  // telemetry / auth-guard / rc-trust / output pipeline.
  // Expose the unwrapped generator for internal dispatchers (e.g. bare
  // `sentry auth`) that must run a subcommand without re-entering the
  // telemetry / auth-guard / rc-trust / output pipeline.
  (cmd as unknown as Record<string, unknown>)["__rawFunc"] = originalFunc;

  return cmd;
}
