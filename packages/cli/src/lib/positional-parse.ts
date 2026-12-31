/**
 * Positionals that Stricli parses and the command resolves.
 *
 * A parser made with {@link boundPositional} gives the command a
 * {@link BoundPositional}:
 *
 * - `target.parsed` is the parsed value. Stricli runs the parse in its
 *   argument scanner, so invalid input fails like any other argument:
 *   `Failed to parse "<input>" for <placeholder>: …` and Stricli's
 *   `InvalidArgument` exit code (-4, shown as 252).
 * - `target.resolved` starts the positional's own resolver on first access
 *   and returns its promise, so `func` awaits it instead of picking and
 *   calling a resolver itself. It runs inside `func`, after the auth guard
 *   and rc URL check.
 * - `target.raw` is what the user typed (`undefined` if omitted).
 *
 * The parse must have no side effects: it runs before the auth guard, and
 * also when a later argument fails to parse. Work that changes state, such
 * as applying the host of a pasted Sentry URL, belongs in the resolver.
 *
 * `buildCommand` also runs these parsers on positionals that reach the
 * command as plain strings (the SDK invoke path and tests calling the loaded
 * func) and on omitted optional ones (parsed from `undefined`), so `func`
 * always gets a {@link BoundPositional}. Shared code that handles any
 * positional (plural alias interception, `help` recovery, telemetry) reads
 * the raw input with {@link rawPositional}.
 *
 * {@link boundArguments} does the same for positionals whose meaning depends
 * on how many arguments were given, such as `[<org>/<project>] <id>`. A
 * Stricli parser sees one argument at a time, so `buildCommand` parses all
 * of them at once before `func` runs and hands `func` one
 * {@link BoundArguments}.
 */

import { ArgumentParseError } from "@stricli/core";
import type { SentryContext } from "../context.js";
import {
  type CompletionTarget,
  getCompletionTarget,
  withCompletionTarget,
} from "./completion-target.js";
import { namesLocal } from "./local-server.js";

/** Destructive-command checks of {@link boundPositional} values. */
const destructiveChecks = new WeakMap<object, () => void>();

/** Binds one raw argument; what a {@link boundPositional} parser does. */
type Bind = (this: unknown, input?: string) => unknown;

/** The {@link Bind} of each parser made by {@link boundPositional}. */
const boundParsers = new WeakMap<object, Bind>();

/**
 * Parses every argument of a {@link boundArguments} positional at once, into
 * a {@link BoundArguments}.
 */
type ArgumentsParser = (this: unknown, raw: readonly string[]) => object;

/** Whole-argument parsers of {@link boundArguments} positionals. */
const argumentParsers = new WeakMap<object, ArgumentsParser>();

/** Leading arguments {@link skipLeadingArgument} left out, by bound value. */
const skippedArguments = new WeakMap<object, string>();

/** Usage lines of {@link boundArguments} positionals, from their `args`. */
const argumentUsages = new WeakMap<object, string>();

/**
 * One argument word in the usage line of a {@link boundArguments}
 * positional.
 */
export type PositionalArg = {
  /**
   * The word's placeholder. Each part between `/` or `:` is its own
   * placeholder: `event-id` is `<event-id>`, `org/project` is
   * `<org>/<project>`, and `name:platform` is `<name>:<platform>`. A word
   * can end in a separator: `org/` is `<org>/`.
   */
  readonly name: string;
  /**
   * An optional target written in front of the word, joined by a slash:
   * `org` is `[<org>/]`, `org/project` is `[<org>/<project>/]`, and
   * `org/[project]` is `[<org>/[<project>/]]`.
   */
  readonly prefix?: "org" | "org/project" | "org/[project]";
  /** The word can be left out. */
  readonly optional?: boolean;
  /** The word can repeat. */
  readonly variadic?: boolean;
};

const PREFIX_USAGE: Record<NonNullable<PositionalArg["prefix"]>, string> = {
  org: "[<org>/]",
  "org/project": "[<org>/<project>/]",
  "org/[project]": "[<org>/[<project>/]]",
};

/** Separators between the placeholders of one argument word. */
const NAME_SEPARATOR_RE = /([/:])/;

/** One argument word of a usage line. */
function formatArg({
  name,
  prefix,
  optional,
  variadic,
}: PositionalArg): string {
  const placeholders = name
    .split(NAME_SEPARATOR_RE)
    .map((part) =>
      part === "" || NAME_SEPARATOR_RE.test(part) ? part : `<${part}>`,
    )
    .join("");
  const word = `${prefix ? PREFIX_USAGE[prefix] : ""}${placeholders}`;
  if (optional) {
    return `[${word}${variadic ? "..." : ""}]`;
  }
  if (!variadic) {
    return word;
  }
  // `<issue...>` for one placeholder, `<name>:<platform>...` for several
  return NAME_SEPARATOR_RE.test(name)
    ? `${word}...`
    : word.replace(/>$/, "...>");
}

/**
 * The usage line of `args`, such as `[<org>/<project>/]<event-id>`. Commands
 * use it for usage in error hints, and `buildCommand` for `--help` and
 * introspection.
 */
export function formatArgs(args: readonly PositionalArg[]): string {
  return args.map(formatArg).join(" ");
}

/** The usage line of a {@link boundArguments} positional, if it is one. */
export function argumentsUsage(positional: unknown): string | undefined {
  return typeof positional === "object" && positional !== null
    ? argumentUsages.get(positional)
    : undefined;
}

/**
 * A parsed positional value bound to its resolver, which runs once, on the
 * first `resolved` read.
 */
export class BoundPositional<T, R, RAW = string | undefined> {
  #resolved: Promise<R> | undefined;
  readonly #resolve: (value: T) => Promise<R>;

  /**
   * What the user typed; `undefined` for an omitted positional, every
   * argument for {@link boundArguments}.
   */
  readonly raw: RAW;
  /** The parsed value. */
  readonly parsed: T;

  constructor(raw: RAW, parsed: T, resolve: (value: T) => Promise<R>) {
    this.raw = raw;
    this.parsed = parsed;
    this.#resolve = resolve;
  }

  /** The resolved value; rejects on a resolve error. */
  get resolved(): Promise<R> {
    this.#resolved ??= this.#resolve(this.parsed);
    return this.#resolved;
  }
}

/**
 * Build a positional parser that hands the command a {@link BoundPositional}.
 *
 * @param kind - Shell completion kind for the positional
 * @param parse - Parses the raw input (`undefined` when omitted); may throw.
 *   Must have no side effects
 * @param resolve - Resolves the parsed value; gets the command context that
 *   Stricli passes to parsers as `this`, and the raw input
 * @param checkDestructive - Throws when the parsed value is not allowed in a
 *   destructive command (see {@link checkDestructive})
 */
export function boundPositional<T, R, C>(
  kind: CompletionTarget,
  parse: (raw: string | undefined) => T,
  resolve: (value: T, context: C, raw: string | undefined) => Promise<R>,
  checkDestructive?: (value: T, context: C) => void,
): (this: C, input?: string) => BoundPositional<T, R> {
  const bind = function (this: C, input?: string): BoundPositional<T, R> {
    const value = new BoundPositional(input, parse(input), (parsed: T) =>
      resolve(parsed, this, input),
    );
    if (checkDestructive) {
      destructiveChecks.set(value, () => checkDestructive(value.parsed, this));
    }
    return value;
  };
  const parser = withCompletionTarget(kind, function (this: C, input?: string) {
    // `buildCommand` binds `@local` after it refuses commands that don't read
    // it, so there it never fails here as a malformed argument
    return namesLocal(input)
      ? (input as unknown as BoundPositional<T, R>)
      : bind.call(this, input);
  });
  boundParsers.set(parser, bind as Bind);
  return parser;
}

/** Every argument of a {@link boundArguments} positional, parsed and bound. */
export type BoundArguments<T, R> = BoundPositional<T, R, readonly string[]>;

/**
 * Build an array positional whose arguments parse as a whole, for syntaxes
 * where what an argument means depends on how many were given (e.g.
 * `[<org>/<project>] <id>`, or a trailing trace ID). `func` gets one
 * {@link BoundArguments} instead of `...args: string[]`.
 *
 * Stricli only tags each argument for completion as `kind`. `buildCommand`
 * then parses them all before `func` runs. A parse error becomes Stricli's
 * {@link ArgumentParseError}, which fails like any other argument (exit 252),
 * unless an argument is `help`: then it turns into the command's help.
 *
 * @param options.args - The argument words, for the usage line (see
 *   {@link formatArgs})
 * @param options.kind - What the arguments complete; omit for none
 * @param options.parse - Parses all the arguments, possibly none; may
 *   throw. Must have no side effects
 * @param options.resolve - Resolves the parsed value; gets the command
 *   context and the raw arguments
 */
export function boundArguments<T, R>(options: {
  readonly args: readonly PositionalArg[];
  readonly brief: string;
  readonly kind?: CompletionTarget;
  readonly parse: (raw: readonly string[]) => T;
  readonly resolve: (
    value: T,
    context: SentryContext,
    raw: readonly string[],
  ) => Promise<R>;
}): {
  readonly kind: "array";
  readonly parameter: {
    readonly placeholder: string;
    readonly brief: string;
    readonly parse: (input: string) => string;
  };
} {
  const identity = (input: string) => input;
  // Stricli names the arguments by this, e.g. `org/project/event-id`
  const placeholder = options.args
    .map(({ name, prefix }) =>
      [prefix?.replace(/[[\]]/g, ""), name].filter(Boolean).join("/"),
    )
    .join(" ");
  const positional = {
    kind: "array",
    parameter: {
      placeholder,
      brief: options.brief,
      parse: options.kind
        ? withCompletionTarget(options.kind, identity)
        : identity,
    },
  } as const;
  const usage = formatArgs(options.args);
  argumentParsers.set(positional, function (this: unknown, values) {
    const raw = [...values];
    let parsed: T;
    try {
      parsed = options.parse(raw);
    } catch (error) {
      throw new ArgumentParseError(
        usage as ConstructorParameters<typeof ArgumentParseError>[0],
        raw.join(" "),
        error,
      );
    }
    return new BoundPositional(raw, parsed, (value: T) =>
      options.resolve(value, this as SentryContext, raw),
    );
  });
  argumentUsages.set(positional, usage);
  return positional;
}

/**
 * Wrap a {@link boundArguments} positional so a leading argument that
 * `skip` matches is left out before the arguments are parsed;
 * {@link skippedArgument} returns it. Other positionals are returned as
 * they are.
 */
export function skipLeadingArgument<P>(
  positional: P,
  skip: (arg: string) => boolean,
): P {
  const parseAll =
    typeof positional === "object" && positional !== null
      ? argumentParsers.get(positional)
      : undefined;
  if (!parseAll) {
    return positional;
  }
  const skipping = { ...(positional as object) } as P & object;
  const usage = argumentUsages.get(positional as object);
  if (usage) {
    argumentUsages.set(skipping, usage);
  }
  argumentParsers.set(skipping, function (this: unknown, values) {
    const [first, ...rest] = values;
    if (first === undefined || !skip(first)) {
      return parseAll.call(this, values);
    }
    const bound = parseAll.call(this, rest);
    skippedArguments.set(bound, first);
    return bound;
  });
  return skipping;
}

/** The argument {@link skipLeadingArgument} left out of `value`, if any. */
export function skippedArgument(value: unknown): string | undefined {
  return value instanceof BoundPositional
    ? skippedArguments.get(value)
    : undefined;
}

/** SDK param names of {@link withSdkParams} positionals. */
const sdkParams = new WeakMap<object, readonly SdkParam[]>();

/** One named SDK param of a {@link withSdkParams} positional. */
export type SdkParam = { readonly name: string; readonly brief: string };

/**
 * Give a {@link boundArguments} positional named SDK params, in argument
 * order, instead of `...positional`, so a command that had a tuple keeps its
 * SDK call (`sdk.sourcemap.upload({ directory })`). The SDK passes an omitted
 * param before a given one as `""`, which the parser must read as omitted.
 */
export function withSdkParams<P extends object>(
  positional: P,
  params: readonly SdkParam[],
): P {
  sdkParams.set(positional, params);
  return positional;
}

/** The {@link withSdkParams} params of a positional, if any. */
export function sdkParamsOf(
  positional: unknown,
): readonly SdkParam[] | undefined {
  return typeof positional === "object" && positional !== null
    ? sdkParams.get(positional)
    : undefined;
}

/** A Stricli positional definition — the subset that carries the parsers. */
type PositionalDef =
  | { kind: "tuple"; parameters: readonly PositionalParam[] }
  | { kind: "array"; parameter: PositionalParam };

type PositionalParam = { parse?: unknown; placeholder?: string };

/** The {@link Bind} of the positional at an index, if it has one. */
function bindAt(def: PositionalDef, index: number): Bind | undefined {
  const parse =
    def.kind === "array" ? def.parameter.parse : def.parameters[index]?.parse;
  return typeof parse === "function" ? boundParsers.get(parse) : undefined;
}

/**
 * Give every {@link boundPositional} positional its value, and parse the
 * arguments of a {@link boundArguments} positional into one
 * {@link BoundArguments}.
 *
 * Stricli already ran the {@link boundPositional} parsers for typed input.
 * This covers callers that skip its scanner (the SDK invoke path, tests
 * calling the loaded func), which pass raw strings, `@local` targets, and
 * omitted optional positionals, which Stricli leaves `undefined`. Other
 * positionals are left as they are.
 *
 * @param context - Passed to each parser as `this`, as Stricli does
 * @throws The parser's error for an invalid raw string, or an
 *   {@link ArgumentParseError} for {@link boundArguments}
 */
export function applyBoundPositionals(
  args: readonly unknown[],
  positional: unknown,
  context: unknown,
): unknown[] {
  const def = positional as PositionalDef | undefined;
  if (!def) {
    return [...args];
  }
  const parseAll = argumentParsers.get(def);
  if (parseAll) {
    // Already parsed when a wrapper applies them again
    if (args.length === 1 && args[0] instanceof BoundPositional) {
      return [...args];
    }
    return [parseAll.call(context, args as readonly string[])];
  }
  const count =
    def.kind === "tuple"
      ? Math.max(args.length, def.parameters.length)
      : args.length;
  return Array.from({ length: count }, (_, index) => {
    const arg = args[index];
    const bind = bindAt(def, index);
    const missing = arg === undefined && def.kind === "tuple";
    if (!bind || !(typeof arg === "string" || missing)) {
      return arg;
    }
    try {
      return bind.call(context, arg);
    } catch (error) {
      if (!namesLocal(arg)) {
        throw error;
      }
      // Stricli's scanner left it unparsed, so fail as its parser would
      const { placeholder = "argument" } =
        (def.kind === "array" ? def.parameter : def.parameters[index]) ?? {};
      throw new ArgumentParseError(
        placeholder as ConstructorParameters<typeof ArgumentParseError>[0],
        arg as string,
        error,
      );
    }
  });
}

/** Completion kinds of positionals that can name an organization. */
const ORG_KINDS: ReadonlySet<CompletionTarget | undefined> = new Set([
  "org",
  "org/project",
  "issue",
  "dashboard",
  "project-spec",
] as const);

/** What the user typed for the positionals that can name an organization. */
export function orgArguments(
  args: readonly unknown[],
  positional: unknown,
): unknown[] {
  const def = positional as PositionalDef | undefined;
  return args.flatMap((arg, index) => {
    const parse =
      def?.kind === "array"
        ? def.parameter.parse
        : def?.parameters[index]?.parse;
    return ORG_KINDS.has(getCompletionTarget(parse)) ? rawPositional(arg) : [];
  });
}

/**
 * Run the destructive-command checks of these positionals, such as a target
 * refusing to auto-detect. Other values are ignored.
 *
 * @throws The first failing check's error
 */
export function checkDestructive(args: readonly unknown[]): void {
  for (const arg of args) {
    if (arg instanceof BoundPositional) {
      destructiveChecks.get(arg)?.();
    }
  }
}

/**
 * What the user typed for a positional value.
 *
 * @returns `value.raw` for a {@link BoundPositional} (every argument for
 *   {@link BoundArguments}), otherwise `value`
 */
export function rawPositional(value: unknown): unknown {
  return value instanceof BoundPositional ? value.raw : value;
}
