/**
 * Positionals that name issues: one, or several.
 *
 * The arguments are parsed (`parseIssueArgument`, `parseIssueArguments`)
 * before the command runs, so a malformed one fails like any other
 * argument. For one issue, `target.resolved` finds it with `resolveIssue`,
 * inside `func` after the auth guard; that is also where the server of a
 * pasted issue URL is applied. See `positional-parse.ts`.
 */

import { type LazyCommand, sentry } from "../../lib/app-identity.js";
import { issueSelectorHelp } from "../../lib/arg-parsing.js";
import { ISSUE_TARGET } from "../../lib/completion-target.js";
import { ContextError } from "../../lib/errors.js";
import {
  type IssueArgument,
  parseIssueArgument,
  parseIssueArguments,
} from "../../lib/issue-arguments.js";
import {
  type BoundArguments,
  type BoundPositional,
  boundArguments,
  boundPositional,
} from "../../lib/positional-parse.js";
import { type ResolvedIssueResult, resolveIssue } from "./utils.js";

/**
 * A parsed issue argument that resolves to the issue. `parsed` is
 * `undefined` only when the argument was left out, such as by a plural
 * alias the command intercepted.
 */
export type IssueTarget = BoundPositional<
  IssueArgument | undefined,
  ResolvedIssueResult
>;

/** How the command is named in recovery hints. */
type IssueCommand = {
  /** The subcommand, e.g. `"view"` */
  readonly command: string;
  /** The command before it (default: `sentry issue`) */
  readonly commandBase?: LazyCommand;
};

/** The default {@link IssueCommand.commandBase}. */
const issueBase = () => sentry`issue`;

/** What the issue resolver needs from the command context. */
type IssueTargetContext = { readonly cwd: string };

/** Brief of an issue positional, listing the forms it takes. */
const ISSUE_POSITIONAL_BRIEF =
  "Issue: @latest, @most_frequent, <org>/ID, <org>/<project>#ID, <project>-suffix, ID, suffix, or quoted search text";

/**
 * The forms an issue argument takes, as `fullDescription` lines, for every
 * command that takes one. The docs-site table comes from the `@form` lines
 * of `grammar/issue-argument.pegjs`; keep the two in step.
 */
export const ISSUE_FORMATS_HELP =
  "Issue formats:\n" +
  issueSelectorHelp() +
  "  <org>/ID         - Explicit org: sentry/EXTENSION-7, sentry/cli-G\n" +
  "  <org>/@selector  - Selector with org: my-org/@latest\n" +
  "  <project>-suffix - Project + suffix: cli-G, spotlight-electron-4Y\n" +
  "  ID               - Short ID: CLI-G (uses configured org when set)\n" +
  "  suffix           - Suffix only: G (requires DSN context)\n" +
  "  numeric          - Numeric ID: 123456789\n" +
  "  org/project#ID   - GitHub-style: my-org/my-project#PROJ-123\n" +
  '  "<text>"         - Search text with spaces, matching one issue: "Network request failed"';

function parseIssueTargetInput(raw: string | undefined) {
  return raw === undefined ? undefined : parseIssueArgument(raw);
}

/**
 * An issue target's parsed argument (`target.parsed`), for a command that
 * resolves the issue itself, with recovery hints `target.resolved` cannot
 * know (such as its other arguments).
 *
 * @throws {ContextError} When the argument was left out
 */
export function requireIssueArgument(
  issue: IssueArgument | undefined,
  issueCommand: IssueCommand,
): IssueArgument {
  if (issue) {
    return issue;
  }
  const { command, commandBase = issueBase } = issueCommand;
  throw new ContextError("Issue ID", `${commandBase()} ${command} <issue>`);
}

/**
 * Positional parser for one issue, bound to {@link resolveIssue}.
 *
 * @param issueCommand - The command, for recovery hints
 */
function issueTarget(
  issueCommand: IssueCommand,
): (this: IssueTargetContext, input?: string) => IssueTarget {
  const { command, commandBase = issueBase } = issueCommand;
  return boundPositional(
    ISSUE_TARGET,
    parseIssueTargetInput,
    async (issue, context: IssueTargetContext) =>
      await resolveIssue({
        issueArg: requireIssueArgument(issue, issueCommand),
        cwd: context.cwd,
        command,
        commandBase: commandBase(),
      }),
  );
}

/** The `<issue>` parameter of a tuple positional, for {@link issueTarget}. */
export function issueParameter(issueCommand: IssueCommand) {
  return {
    placeholder: "issue",
    brief: ISSUE_POSITIONAL_BRIEF,
    parse: issueTarget(issueCommand),
  } as const;
}

/** A positional that takes one issue. */
export function issuePositional(issueCommand: IssueCommand) {
  return {
    kind: "tuple",
    parameters: [issueParameter(issueCommand)],
  } as const;
}

/**
 * Several issues, parsed. `issues.resolved` gives them back unresolved:
 * each command resolves them itself (`resolveIssue`, which also applies the
 * server of a pasted issue URL), because each handles an issue it cannot
 * find its own way (a warning in `issue view`, an error in `issue merge`).
 */
export type IssuesArguments = BoundArguments<
  readonly IssueArgument[],
  readonly IssueArgument[]
>;

/** The issues without repeats, keeping the first of each. */
function distinctIssues(
  issues: readonly IssueArgument[],
): readonly IssueArgument[] {
  const seen = new Set<string>();
  return issues.filter(({ text }) => {
    if (seen.has(text)) {
      return false;
    }
    seen.add(text);
    return true;
  });
}

/**
 * A positional that takes several issues (`<issue>...`), each in any form
 * {@link issuePositional} takes. Every whitespace-separated word is an
 * issue, unless they are search text (see `parseIssueArguments`).
 *
 * @param options.brief - The positional's help text
 * @param options.usageHint - Usage shown when no issue is given
 * @param options.distinct - Whether to drop repeated issues, keeping the
 *   first of each
 * @param options.optional - Whether the command may get none, to report
 *   the count itself
 */
export function issuesPositional(options: {
  readonly brief: string;
  readonly usageHint: LazyCommand;
  readonly distinct?: boolean;
  readonly optional?: boolean;
}) {
  const { brief, usageHint, distinct = false, optional = false } = options;
  return boundArguments({
    args: [{ name: "issue", variadic: true }],
    brief,
    kind: ISSUE_TARGET,
    parse: (raw): readonly IssueArgument[] => {
      const issues = parseIssueArguments(raw, {
        usageHint: usageHint(),
        optional,
      });
      return distinct ? distinctIssues(issues) : issues;
    },
    resolve: (issues: readonly IssueArgument[]) => Promise.resolve(issues),
  });
}

/** Issues and the value after them, such as the assignee of `issue assign`. */
export type IssuesWithValue<V> = {
  readonly issues: readonly IssueArgument[];
  readonly value: V;
};

/**
 * {@link IssuesWithValue}, parsed. Like {@link IssuesArguments}, the issues
 * come back unresolved.
 */
export type IssuesWithValueArguments<V> = BoundArguments<
  IssuesWithValue<V>,
  IssuesWithValue<V>
>;

/**
 * A positional that takes several issues and one value after them,
 * `<issue>... <value>`, for a command that cannot run without the value
 * (`issue assign CLI-G5 CLI-G6 @me`). The last argument is the value, and
 * the ones before it are issues, as {@link issuesPositional} parses them;
 * repeated issues are dropped. `func` declares the value's type, as
 * {@link IssuesWithValueArguments}.
 *
 * @param options.brief - The positional's help text
 * @param options.usageHint - Usage shown when an issue or the value is missing
 * @param options.value.name - Name of the value in usage lines
 * @param options.value.label - What the value is, for the missing-value error
 * @param options.value.parse - Parses the value; may throw
 */
export function issuesWithValuePositional(options: {
  readonly brief: string;
  readonly usageHint: LazyCommand;
  readonly value: {
    readonly name: string;
    readonly label: string;
    readonly parse: (raw: string) => unknown;
  };
}) {
  const { brief, usageHint, value } = options;
  return boundArguments({
    args: [{ name: "issue", variadic: true }, { name: value.name }],
    brief,
    kind: ISSUE_TARGET,
    parse: (raw): IssuesWithValue<unknown> => {
      if (raw.length === 1) {
        throw new ContextError(value.label, usageHint(), []);
      }
      const issues = parseIssueArguments(raw.slice(0, -1), {
        usageHint: usageHint(),
      });
      return {
        issues: distinctIssues(issues),
        value: value.parse(raw.at(-1) ?? ""),
      };
    },
    resolve: (parsed: IssuesWithValue<unknown>) => Promise.resolve(parsed),
  });
}
