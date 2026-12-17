/**
 * Positional arguments of the `attribute context` commands: an optional
 * target, the attribute, and for `brief`, `details`, and `examples` the
 * value to save. Also resolves the target to where the context lives: one
 * project, or the whole organization.
 */

import { sentry } from "../../../lib/app-identity.js";
import {
  type ParsedOrgProject,
  parseOrgProjectInput,
} from "../../../lib/arg-parsing.js";
import { parseTypedAttributeKey } from "../../../lib/attribute-search.js";
import { ContextError, ValidationError } from "../../../lib/errors.js";
import { requireExplicitTarget } from "../../../lib/mutate-command.js";
import type { BoundArguments } from "../../../lib/positional-parse.js";
import {
  resolveOrgOptionalTarget,
  resolveProjectBoundTarget,
} from "../../../lib/resolve-target.js";
import { applySentryUrlContext } from "../../../lib/sentry-url-parser.js";
import { joinTextWords } from "../../../lib/text-positional.js";

/** Sentry's limit on a context's brief, in characters. */
export const MAX_BRIEF_LENGTH = 280;

/** The `project` value that asks for organization-wide context. */
const ORG_WIDE_PROJECT = "-1";

/** Usage line of `attribute context brief`. */
export const briefUsageHint = () =>
  sentry`attribute context brief [<org>/<project>] <attribute> <brief>`;

/** Usage line of `attribute context details`. */
export const detailsUsageHint = () =>
  sentry`attribute context details [<org>/<project>] <attribute> <details>`;

/** Usage line of `attribute context examples`. */
export const examplesUsageHint = () =>
  sentry`attribute context examples [<org>/<project>] <attribute> <example>...`;

/** Usage line of `attribute context delete`. */
export const deleteUsageHint = () =>
  sentry`attribute context delete <org>/<project> <attribute>`;

/** `[<org>/<project>] <attribute>`, parsed. */
export type ContextArguments = {
  /** A project, a whole organization (`<org>/`), or auto-detected */
  readonly target: ParsedOrgProject;
  /** Server of a pasted Sentry URL, for `applySentryUrlContext` */
  readonly baseUrl?: string | undefined;
  /** The attribute's name or typed key, as given */
  readonly attribute: string;
};

/** `[<org>/<project>] <attribute> <value>`, parsed. */
export type ContextValueArguments<T> = ContextArguments & {
  /** The value to save, from the arguments after the attribute */
  readonly value: T;
};

/**
 * Whether the first argument is the target rather than the attribute: it
 * holds a `/` (`<org>/<project>`, `<org>/`, or a Sentry URL) and isn't a
 * typed key such as `tags[a/b,string]`. Attribute names rarely hold a `/`;
 * one that does needs the target given before it.
 */
function isTargetArgument(arg: string): boolean {
  return arg.includes("/") && !parseTypedAttributeKey(arg);
}

/**
 * Take the target off the front of the arguments, if there is one.
 *
 * A Sentry URL must name a project. Most URLs only name the organization,
 * and reading one as `<org>/` would quietly save organization-wide context,
 * so organization-wide context must be asked for as `<org>/`.
 *
 * @throws {ValidationError} When a Sentry URL doesn't name a project
 */
function splitTarget(args: readonly string[]): {
  target: ParsedOrgProject;
  baseUrl?: string | undefined;
  rest: readonly string[];
} {
  const [first, ...rest] = args;
  if (first !== undefined && isTargetArgument(first)) {
    const { parsed, baseUrl } = parseOrgProjectInput(first);
    if (baseUrl && parsed.type !== "explicit") {
      throw new ValidationError(
        "This Sentry URL doesn't name a project. Pass <org>/<project>, or <org>/ for organization-wide context.",
        "target",
      );
    }
    return { target: parsed, baseUrl, rest };
  }
  return { target: parseOrgProjectInput(undefined).parsed, rest: args };
}

/**
 * Take the target and the attribute off the front of the arguments.
 *
 * @throws {ContextError} When the attribute is missing
 */
function splitAttribute(
  args: readonly string[],
  usageHint: string,
): ContextArguments & { readonly values: readonly string[] } {
  const { target, baseUrl, rest } = splitTarget(args);
  const [attribute, ...values] = rest;
  if (!attribute) {
    throw new ContextError("Attribute name", usageHint, []);
  }
  return { target, baseUrl, attribute, values };
}

/**
 * Parse `[<org>/<project>] <attribute> <text>`: the words after the
 * attribute are the text, so quoting is optional.
 *
 * @throws {ContextError} When the attribute or the text is missing
 */
function parseTextValue(
  args: readonly string[],
  what: string,
  usageHint: string,
): ContextValueArguments<string> {
  const { values, ...input } = splitAttribute(args, usageHint);
  const value = joinTextWords(values);
  if (!value) {
    throw new ContextError(what, usageHint, []);
  }
  return { ...input, value };
}

/**
 * Parse `[<org>/<project>] <attribute> <brief>` for `attribute context
 * brief`. Has no side effects.
 *
 * @throws {ContextError} When the attribute or the brief is missing
 * @throws {ValidationError} When the brief is longer than Sentry allows
 */
export function parseContextBriefArguments(
  args: readonly string[],
): ContextValueArguments<string> {
  const input = parseTextValue(args, "Brief", briefUsageHint());
  if (input.value.length > MAX_BRIEF_LENGTH) {
    throw new ValidationError(
      `The brief is ${input.value.length} characters; Sentry allows at most ${MAX_BRIEF_LENGTH}.`,
      "brief",
    );
  }
  return input;
}

/**
 * Parse `[<org>/<project>] <attribute> <details>` for `attribute context
 * details`. Has no side effects.
 *
 * @throws {ContextError} When the attribute or the details are missing
 */
export function parseContextDetailsArguments(
  args: readonly string[],
): ContextValueArguments<string> {
  return parseTextValue(args, "Details", detailsUsageHint());
}

/**
 * Parse `[<org>/<project>] <attribute> <example>...` for `attribute
 * context examples`. Each argument after the attribute is one example, so a
 * value with a space or a comma is still one example. Has no side effects.
 *
 * @throws {ContextError} When the attribute or the examples are missing
 * @throws {ValidationError} When an example is blank
 */
export function parseContextExamplesArguments(
  args: readonly string[],
): ContextValueArguments<string[]> {
  const usageHint = examplesUsageHint();
  const { values, ...input } = splitAttribute(args, usageHint);
  if (values.length === 0) {
    throw new ContextError("Example value", usageHint, []);
  }
  const examples = values.map((v) => v.trim());
  if (examples.includes("")) {
    throw new ValidationError("An example value can't be empty.", "examples");
  }
  return { ...input, value: examples };
}

/**
 * Parse `<org>/<project> <attribute>` for `attribute context delete`. The
 * target may be left out here; the delete command refuses an
 * auto-detected one. Has no side effects.
 *
 * @throws {ContextError} When the attribute is missing
 * @throws {ValidationError} When there are arguments after the attribute
 */
export function parseContextDeleteArguments(
  args: readonly string[],
): ContextArguments {
  const { target, baseUrl, rest } = splitTarget(args);
  const [attribute, ...extra] = rest;
  if (!attribute) {
    throw new ContextError("Attribute name", deleteUsageHint(), []);
  }
  if (extra.length > 0) {
    throw new ValidationError(
      `Expected at most 2 arguments, got ${args.length}: ${deleteUsageHint()}`,
      "attribute",
    );
  }
  return { target, baseUrl, attribute };
}

/** Where an attribute's context lives, resolved. */
export type ResolvedContextTarget = {
  /** Organization slug */
  readonly org: string;
  /** Project slug, or `undefined` for organization-wide context */
  readonly project: string | undefined;
};

/** The `project` value to send: the project, or `-1` for the whole organization. */
export function contextProjectParam(target: ResolvedContextTarget): string {
  return target.project ?? ORG_WIDE_PROJECT;
}

/**
 * Resolve a parsed target to where the context lives. `<org>/` is the whole
 * organization. Every other form must resolve to one project, including an
 * auto-detected target, which never falls back to the organization.
 *
 * @param options.commandName - Command name for error messages
 * @param options.usageHint - Usage line for error messages
 * @param options.explicitOnly - Refuse an auto-detected target, for `delete`
 * @throws {ContextError} When the target is auto-detected and
 *   `explicitOnly` is set, or can't be resolved
 */
export async function resolveContextTarget(
  input: ContextArguments,
  cwd: string,
  options: {
    readonly commandName: string;
    readonly usageHint: string;
    readonly explicitOnly?: boolean;
  },
): Promise<ResolvedContextTarget> {
  const { commandName, usageHint } = options;
  if (options.explicitOnly) {
    requireExplicitTarget(input.target, "Attribute context target", usageHint);
  }
  if (input.baseUrl) {
    applySentryUrlContext(input.baseUrl);
  }
  if (input.target.type === "org-all") {
    const { org } = await resolveOrgOptionalTarget(
      input.target,
      cwd,
      commandName,
      usageHint,
    );
    return { org, project: undefined };
  }
  const { org, project } = await resolveProjectBoundTarget(
    input.target,
    cwd,
    commandName,
    { usageHint },
  );
  return { org, project };
}

/**
 * The positional of `attribute context brief`, `details`, or `examples`,
 * parsed and bound to its target.
 */
export type AttributeContextValueArguments<T> = BoundArguments<
  ContextValueArguments<T>,
  ResolvedContextTarget
>;

/** `attribute context delete`'s positional, parsed and bound to its target. */
export type AttributeContextDeleteArguments = BoundArguments<
  ContextArguments,
  ResolvedContextTarget
>;
