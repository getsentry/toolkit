/**
 * Issue arguments: the issue ID, short ID, selector, URL, or search text
 * that `issue view`, `issue explain`, and every other issue command takes.
 *
 * An argument is parsed like any ID argument, by `parseIdArguments()` with
 * `ID_KINDS.issue` (`id-arguments.ts`): an issue identifier is one whole
 * token, which `issue-identifier.ts` takes apart, and anything that cannot
 * be one (text with spaces) is a name, which the command searches issues
 * for. Commands that take several issues (`parseIssueArguments`) take
 * search text too, as long as it cannot be a list of IDs.
 */

import { sentry } from "./app-identity.js";
import { firstNonBlankLine, splitNewlineArg } from "./arg-parsing.js";
import { ContextError, ValidationError } from "./errors.js";
import { ID_KINDS, parseIdArguments } from "./id-arguments.js";
import {
  type ParsedIssueArg,
  parseIssueIdentifier,
} from "./issue-identifier.js";
import {
  hasSpacedLocalSession,
  isLocalTargetArgument,
  LOCAL_ORG,
  targetInHint,
} from "./local-server.js";
import { applySentryUrlContext } from "./sentry-url-parser.js";
import { isAllDigits, shellQuote } from "./utils.js";

export type { ParsedIssueArg } from "./issue-identifier.js";

/** An issue argument, parsed. */
export type IssueArgument = {
  /** The argument as typed, for recovery hints */
  readonly text: string;
  readonly parsed: ParsedIssueArg;
  /** Server of a pasted Sentry URL, for `applySentryUrlContext` */
  readonly baseUrl?: string;
};

/**
 * Parse an issue argument, without side effects: the server of a pasted
 * Sentry URL is returned as `baseUrl` instead of applied.
 *
 * Only the first non-blank line counts. Multi-line input (command
 * substitution that captured extra output, an identifier with a note, or
 * several newline-separated IDs) would otherwise reach `validateResourceId`
 * and fail with a cryptic "contains a newline" (CLI-1G1). An issue
 * identifier is one token, so joining the lines would make garbage.
 *
 * Text that cannot be an identifier, because it has spaces, is a search:
 * `{ type: "search", query }`.
 *
 * @throws {ValidationError} When the argument is empty or a malformed
 *   identifier, or a Sentry URL has no issue in it
 *
 * @example
 * parseIssueArgument("cli-G").parsed          // { type: "project-search", projectSlug: "cli", suffix: "G" }
 * parseIssueArgument("login timeout").parsed  // { type: "search", query: "login timeout" }
 */
export function parseIssueArgument(arg: string): IssueArgument {
  const input = firstNonBlankLine(arg);
  if (!input) {
    throw new ValidationError(
      "Issue identifier is empty after trimming whitespace.",
      "issue identifier",
    );
  }
  const local = parseLocalIssue(input);
  if (local) {
    return { text: arg, parsed: local };
  }
  // One token: an identifier (validated below, for its own messages) or a
  // name
  const { ids, name } = parseIdArguments([input], ID_KINDS.issue, {
    usageHint: sentry`issue <command> <issue>`,
    validate: false,
  });
  if (name !== undefined) {
    return { text: arg, parsed: { type: "search", query: name } };
  }
  const { parsed, baseUrl } = parseIssueIdentifier(ids[0] ?? input);
  return { text: arg, parsed, ...(baseUrl && { baseUrl }) };
}

/**
 * `@local/<session>/<issue-id>`. A session can have any name, so only the ID
 * is read: like a project before a numeric ID, the session is redundant.
 *
 * @returns `undefined` for every other form
 */
function parseLocalIssue(input: string): ParsedIssueArg | undefined {
  if (!isLocalTargetArgument(input)) {
    return;
  }
  const path = input.slice(LOCAL_ORG.length + 1);
  const id = path.slice(path.lastIndexOf("/") + 1);
  if (isAllDigits(id)) {
    return { type: "explicit-org-numeric", org: LOCAL_ORG, numericId: id };
  }
  return hasSpacedLocalSession(input)
    ? { type: "explicit-org-suffix", org: LOCAL_ORG, suffix: path }
    : undefined;
}

/**
 * An issue argument as typed, for a command in a hint: search text is
 * quoted, so the shell passes it as one argument.
 */
export function issueArgumentInHint({ text, parsed }: IssueArgument): string {
  return parsed.type === "search" ? shellQuote(text) : targetInHint(text);
}

/** How a command takes several issues. */
type IssueArgumentsOptions = {
  /** Usage shown when no issue is given */
  readonly usageHint: string;
  /**
   * Whether the command may get none, to report the count itself (as
   * `issue merge` does, which also takes one from a flag)
   */
  readonly optional?: boolean;
};

/**
 * Whether `word` can only be the suffix of a short ID (`G`, `timeout`): a
 * plain word, with none of the marks of another issue identifier.
 */
function isBareSuffix(word: string): boolean {
  try {
    return parseIssueIdentifier(word).parsed.type === "suffix-only";
  } catch (error) {
    if (error instanceof ValidationError) {
      return false;
    }
    throw error;
  }
}

const LINE_BREAK_RE = /\r?\n/;

/**
 * The issues in one argument of a command that takes several, as typed.
 *
 * Each line holds whitespace-separated issues, such as IDs pasted or piped
 * into one argument (`"CLI-1 CLI-2"`). A line with a plain word among
 * several (`Network request failed`) is search text instead: a list of IDs
 * would not be suffixes alone, which only resolve with a detected project.
 */
function issueTokens(arg: string): string[] {
  return arg.split(LINE_BREAK_RE).flatMap((line) => {
    const words = splitNewlineArg(line);
    return words.length > 1 && words.some(isBareSuffix) ? [line.trim()] : words;
  });
}

/**
 * Parse the arguments of a command that takes several issues, without side
 * effects, like {@link parseIssueArgument} for each issue.
 *
 * Every whitespace-separated word of every argument is an issue, so IDs
 * pasted or piped as one argument (`"CLI-1 CLI-2"`, one per line) still
 * name each issue, unless the line is search text (see `issueTokens`):
 * `sentry issue view "login timeout" CLI-2` takes two issues.
 *
 * @throws {ContextError} When there is no issue, unless optional
 * @throws {ValidationError} When an issue is a malformed identifier, or a
 *   Sentry URL has no issue in it
 *
 * @example
 * parseIssueArguments(["CLI-1", "my-org/CLI-2\n100"], { usageHint })
 * // CLI-1, my-org/CLI-2, and 100, each parsed
 * parseIssueArguments(["login timeout"], { usageHint })
 * // one search: { type: "search", query: "login timeout" }
 */
export function parseIssueArguments(
  args: readonly string[],
  options: IssueArgumentsOptions,
): IssueArgument[] {
  const tokens = args.flatMap(issueTokens);
  if (tokens.length === 0 && !options.optional) {
    throw new ContextError(ID_KINDS.issue.label, options.usageHint, []);
  }
  return tokens.map(parseIssueArgument);
}

/**
 * Parse an issue argument like {@link parseIssueArgument}, and apply the
 * server of a pasted Sentry URL.
 *
 * @throws {ValidationError} When the argument is malformed
 */
export function parseIssueArg(arg: string): ParsedIssueArg {
  const { parsed, baseUrl } = parseIssueArgument(arg);
  if (baseUrl) {
    applySentryUrlContext(baseUrl);
  }
  return parsed;
}
