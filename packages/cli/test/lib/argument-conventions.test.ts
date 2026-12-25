/**
 * Argument conventions across commands.
 *
 * `id-arguments.test.ts` checks the shared grammar for each kind of ID. This
 * file checks the commands built on it: the same input goes through each
 * command's own positional, as Stricli parses it, and every command must
 * read it the same way. Where a command legitimately differs, its row in
 * {@link ID_COMMANDS} says how, so a difference is a decision, not drift.
 */

import { ArgumentParseError } from "@stricli/core";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { viewCommand as agentConversationViewCommand } from "../../src/commands/agent-conversation/view.js";
import { createCommand as alertIssuesCreateCommand } from "../../src/commands/alert/issues/create.js";
import { deleteCommand as alertIssuesDeleteCommand } from "../../src/commands/alert/issues/delete.js";
import { editCommand as alertIssuesEditCommand } from "../../src/commands/alert/issues/edit.js";
import { viewCommand as alertIssuesViewCommand } from "../../src/commands/alert/issues/view.js";
import { createCommand as alertMetricsCreateCommand } from "../../src/commands/alert/metrics/create.js";
import { deleteCommand as alertMetricsDeleteCommand } from "../../src/commands/alert/metrics/delete.js";
import { editCommand as alertMetricsEditCommand } from "../../src/commands/alert/metrics/edit.js";
import { listCommand as alertMetricsListCommand } from "../../src/commands/alert/metrics/list.js";
import { viewCommand as alertMetricsViewCommand } from "../../src/commands/alert/metrics/view.js";
import { createCommand as dashboardCreateCommand } from "../../src/commands/dashboard/create.js";
import { listCommand as dashboardListCommand } from "../../src/commands/dashboard/list.js";
import { restoreCommand as dashboardRestoreCommand } from "../../src/commands/dashboard/restore.js";
import { revisionsCommand as dashboardRevisionsCommand } from "../../src/commands/dashboard/revisions.js";
import { viewCommand as dashboardViewCommand } from "../../src/commands/dashboard/view.js";
import { addCommand as widgetAddCommand } from "../../src/commands/dashboard/widget/add.js";
import { deleteCommand as widgetDeleteCommand } from "../../src/commands/dashboard/widget/delete.js";
import { editCommand as widgetEditCommand } from "../../src/commands/dashboard/widget/edit.js";
import { downloadCommand as eventAttachmentDownloadCommand } from "../../src/commands/event/attachment/download.js";
import { listCommand as eventAttachmentListCommand } from "../../src/commands/event/attachment/list.js";
import { viewCommand as eventAttachmentViewCommand } from "../../src/commands/event/attachment/view.js";
import { listCommand as eventListCommand } from "../../src/commands/event/list.js";
import { viewCommand as eventViewCommand } from "../../src/commands/event/view.js";
import { resolveCommand as feedbackResolveCommand } from "../../src/commands/feedback/resolve.js";
import { spamCommand as feedbackSpamCommand } from "../../src/commands/feedback/spam.js";
import { unresolveCommand as feedbackUnresolveCommand } from "../../src/commands/feedback/unresolve.js";
import { viewCommand as feedbackViewCommand } from "../../src/commands/feedback/view.js";
import { deleteCommand as integrationDeleteCommand } from "../../src/commands/integration/delete.js";
import { activityCommand as issueActivityCommand } from "../../src/commands/issue/activity.js";
import { archiveCommand } from "../../src/commands/issue/archive.js";
import {
  assignCommand as issueAssignCommand,
  unassignCommand as issueUnassignCommand,
} from "../../src/commands/issue/assign.js";
import { commentCommand as issueCommentCommand } from "../../src/commands/issue/comment.js";
import { eventsCommand as issueEventsCommand } from "../../src/commands/issue/events.js";
import { explainCommand as issueExplainCommand } from "../../src/commands/issue/explain.js";
import { linkCommand as issueLinkCommand } from "../../src/commands/issue/link.js";
import { mergeCommand as issueMergeCommand } from "../../src/commands/issue/merge.js";
import { planCommand as issuePlanCommand } from "../../src/commands/issue/plan.js";
import { resolveCommand as issueResolveCommand } from "../../src/commands/issue/resolve.js";
import { relatedCommand as issueRelatedCommand } from "../../src/commands/issue/related.js";
import { tagsCommand as issueTagsCommand } from "../../src/commands/issue/tags.js";
import { unlinkCommand as issueUnlinkCommand } from "../../src/commands/issue/unlink.js";
import { unresolveCommand as issueUnresolveCommand } from "../../src/commands/issue/unresolve.js";
import { prioritizeCommand as issuePrioritizeCommand } from "../../src/commands/issue/prioritize.js";
import { userReportsCommand as issueUserReportsCommand } from "../../src/commands/issue/user-reports.js";
import { viewCommand as issueViewCommand } from "../../src/commands/issue/view.js";
import { listCommand as logListCommand } from "../../src/commands/log/list.js";
import { viewCommand as logViewCommand } from "../../src/commands/log/view.js";
import { viewCommand as orgViewCommand } from "../../src/commands/org/view.js";
import { createCommand as projectCreateCommand } from "../../src/commands/project/create.js";
import { archiveCommand as releaseArchiveCommand } from "../../src/commands/release/archive.js";
import { createCommand as releaseCreateCommand } from "../../src/commands/release/create.js";
import { deleteCommand as releaseDeleteCommand } from "../../src/commands/release/delete.js";
import { deployCommand as releaseDeployCommand } from "../../src/commands/release/deploy.js";
import { commitsCommand as releaseCommitsCommand } from "../../src/commands/release/commits.js";
import { deploysCommand as releaseDeploysCommand } from "../../src/commands/release/deploys.js";
import { finalizeCommand as releaseFinalizeCommand } from "../../src/commands/release/finalize.js";
import { restoreCommand as releaseRestoreCommand } from "../../src/commands/release/restore.js";
import { setCommitsCommand as releaseSetCommitsCommand } from "../../src/commands/release/set-commits.js";
import { viewCommand as releaseViewCommand } from "../../src/commands/release/view.js";
import { enableCommand as dsnEnableCommand } from "../../src/commands/dsn/status.js";
import { downloadCommand as replayDownloadCommand } from "../../src/commands/replay/download.js";
import { viewCommand as replayViewCommand } from "../../src/commands/replay/view.js";
import { listCommand as spanListCommand } from "../../src/commands/span/list.js";
import { viewCommand as spanViewCommand } from "../../src/commands/span/view.js";
import { createCommand as teamCreateCommand } from "../../src/commands/team/create.js";
import { createCommand as tokenCreateCommand } from "../../src/commands/token/create.js";
import { deleteCommand as tokenDeleteCommand } from "../../src/commands/token/delete.js";
import { listCommand as tokenListCommand } from "../../src/commands/token/list.js";
import { logsCommand as traceLogsCommand } from "../../src/commands/trace/logs.js";
import { viewCommand as traceViewCommand } from "../../src/commands/trace/view.js";
import { listCommand as trialListCommand } from "../../src/commands/trial/list.js";
import { startCommand as trialStartCommand } from "../../src/commands/trial/start.js";
import { ContextError, ValidationError } from "../../src/lib/errors.js";
import { buildCommandInfo, type Command } from "../../src/lib/introspect.js";
import {
  applyBoundPositionals,
  BoundPositional,
} from "../../src/lib/positional-parse.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as sentryUrlParser from "../../src/lib/sentry-url-parser.js";

const ID = "aaaa1111bbbb2222cccc3333dddd4444";
const ID2 = "bbbb2222cccc3333dddd4444eeee5555";
const SPAN_ID = "aaaa1111bbbb2222";
const ATTACHMENT_ID = "42";
const SERVER = "https://sentry.example.com";
const TRACE_URL = `${SERVER}/organizations/acme/explore/traces/trace/${ID}/`;
const REPLAY_URL = `${SERVER}/organizations/acme/explore/replays/${ID}/`;
const EVENT_URL = `${SERVER}/organizations/acme/issues/123/events/${ID}/`;

const REVERSED = /^Arguments appear reversed/;
const EXTRA = /^Extra arguments ignored/;

/** How a command read its arguments, the same way for every command. */
type Reading = {
  /**
   * `auto`, `org:<org>`, `project:<project>` (found in any org), or
   * `<org>/<project>`
   */
  readonly target: string;
  readonly ids: readonly string[];
  readonly warnings: readonly string[];
  readonly baseUrl?: string;
};

/** A parsed `[<org>/][<project>]` target, as the parsers return it. */
type ParsedTarget = {
  readonly type: string;
  readonly org?: string;
  readonly project?: string;
  readonly projectSlug?: string;
};

/** A parsed trace target, from `parseTraceArgumentsInput` and friends. */
type TraceInput = {
  readonly parsed: ParsedTarget & { readonly traceId: string };
  readonly warnings: readonly string[];
  readonly baseUrl?: string;
};

/** A `log list` or `span list` parse: a project's items, or a trace's. */
type DualInput =
  | { readonly mode: "trace"; readonly trace: TraceInput }
  | { readonly mode: "project"; readonly target: ParsedTarget };

function describeTarget(target: ParsedTarget): string {
  switch (target.type) {
    case "auto-detect":
      return "auto";
    case "explicit":
      return `${target.org}/${target.project}`;
    case "project-search":
      return `project:${target.projectSlug}`;
    default:
      return `org:${target.org}`;
  }
}

function readTrace(input: TraceInput, extraIds: readonly string[] = []) {
  return {
    target: describeTarget(input.parsed),
    ids: [input.parsed.traceId, ...extraIds],
    warnings: input.warnings,
    ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
  };
}

function readDual(input: DualInput): Reading {
  return input.mode === "trace"
    ? readTrace(input.trace)
    : { target: describeTarget(input.target), ids: [], warnings: [] };
}

function readReplay(input: {
  readonly replayId: string;
  readonly target: ParsedTarget;
  readonly warnings: readonly string[];
  readonly baseUrl?: string;
}): Reading {
  return {
    target: describeTarget(input.target),
    ids: [input.replayId],
    warnings: input.warnings,
    ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
  };
}

/** An event parsed by `event attachment list`, `view` and `download`. */
type EventInput = {
  readonly eventId: string;
  readonly target: ParsedTarget;
  readonly warnings: readonly string[];
  readonly baseUrl?: string;
};

function readEvent(
  input: EventInput,
  extraIds: readonly string[] = [],
): Reading {
  return {
    target: describeTarget(input.target),
    ids: [input.eventId, ...extraIds],
    warnings: input.warnings,
    ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
  };
}

/** A command that takes `[<org>/[<project>/]]<id>`, and how it differs. */
type IdCommand = {
  readonly name: string;
  readonly command: unknown;
  readonly read: (parsed: unknown) => Reading;
  /**
   * What `<x>/<id>` names: org `<x>`, or project `<x>` for commands that
   * need a project
   */
  readonly slashTarget: "org" | "project";
  /** Whether more IDs are taken, not ignored with a warning */
  readonly multiple: boolean;
  /** Whether the ID may be left out, to list a project's items instead */
  readonly optional: boolean;
  /** A Sentry URL with this command's ID, if the command takes one */
  readonly url?: string;
  /** Arguments every input gets after the ID, such as `span view`'s span ID */
  readonly trailing?: readonly string[];
  /**
   * Whether `<org>/<project> <id>` works. `span view` reads its first
   * argument as the trace, so the target must be joined to it
   */
  readonly separateTarget: boolean;
};

const ID_COMMANDS: readonly IdCommand[] = [
  {
    name: "trace view",
    command: traceViewCommand,
    read: (parsed) => readTrace((parsed as { trace: TraceInput }).trace),
    slashTarget: "org",
    multiple: false,
    optional: false,
    url: TRACE_URL,
    separateTarget: true,
  },
  {
    name: "trace logs",
    command: traceLogsCommand,
    read: (parsed) => readTrace(parsed as TraceInput),
    slashTarget: "org",
    multiple: false,
    optional: false,
    url: TRACE_URL,
    separateTarget: true,
  },
  {
    name: "span view",
    command: spanViewCommand,
    read: (parsed) => {
      const input = parsed as {
        trace: TraceInput;
        rawSpanIds: readonly string[];
      };
      return readTrace(input.trace, input.rawSpanIds);
    },
    slashTarget: "project",
    multiple: true,
    optional: false,
    url: TRACE_URL,
    trailing: [SPAN_ID],
    separateTarget: false,
  },
  {
    name: "span list",
    command: spanListCommand,
    read: (parsed) => readDual(parsed as DualInput),
    slashTarget: "project",
    multiple: false,
    optional: true,
    url: TRACE_URL,
    separateTarget: true,
  },
  {
    name: "log list",
    command: logListCommand,
    read: (parsed) => readDual(parsed as DualInput),
    slashTarget: "org",
    multiple: false,
    optional: true,
    url: TRACE_URL,
    separateTarget: true,
  },
  {
    name: "log view",
    command: logViewCommand,
    read: (parsed) => {
      const input = parsed as {
        rawLogIds: readonly string[];
        warnings: readonly string[];
        target: { parsed: ParsedTarget; baseUrl?: string };
      };
      return {
        target: describeTarget(input.target.parsed),
        ids: input.rawLogIds,
        warnings: input.warnings,
        ...(input.target.baseUrl ? { baseUrl: input.target.baseUrl } : {}),
      };
    },
    slashTarget: "project",
    multiple: true,
    optional: false,
    // Logs have no URL of their own
    separateTarget: true,
  },
  {
    name: "event view",
    command: eventViewCommand,
    read: (parsed) => {
      const input = parsed as {
        eventId: string;
        target: ParsedTarget;
        selector?: string;
        extraEventIds?: readonly string[];
        warnings: readonly string[];
        baseUrl?: string;
      };
      return {
        target: describeTarget(input.target),
        // A selector (the default without an ID) names no event ID
        ids: input.selector
          ? []
          : [input.eventId, ...(input.extraEventIds ?? [])],
        warnings: input.warnings,
        ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
      };
    },
    slashTarget: "project",
    multiple: true,
    optional: true,
    url: EVENT_URL,
    separateTarget: true,
  },
  {
    name: "event attachment list",
    command: eventAttachmentListCommand,
    read: (parsed) => readEvent(parsed as EventInput),
    slashTarget: "project",
    multiple: false,
    optional: false,
    url: EVENT_URL,
    separateTarget: true,
  },
  {
    name: "event attachment download",
    command: eventAttachmentDownloadCommand,
    read: (parsed) => {
      const input = parsed as { event: EventInput; attachment: string };
      return readEvent(input.event, [input.attachment]);
    },
    slashTarget: "project",
    multiple: false,
    optional: false,
    url: EVENT_URL,
    trailing: [ATTACHMENT_ID],
    separateTarget: true,
  },
  {
    name: "event attachment view",
    command: eventAttachmentViewCommand,
    read: (parsed) => {
      const input = parsed as { event: EventInput; attachment: string };
      return readEvent(input.event, [input.attachment]);
    },
    slashTarget: "project",
    multiple: false,
    optional: false,
    url: EVENT_URL,
    trailing: [ATTACHMENT_ID],
    separateTarget: true,
  },
  {
    name: "replay view",
    command: replayViewCommand,
    read: (parsed) => readReplay(parsed as Parameters<typeof readReplay>[0]),
    slashTarget: "org",
    multiple: false,
    optional: false,
    url: REPLAY_URL,
    separateTarget: true,
  },
  {
    name: "replay download",
    command: replayDownloadCommand,
    read: (parsed) => readReplay(parsed as Parameters<typeof readReplay>[0]),
    slashTarget: "org",
    multiple: false,
    optional: false,
    url: REPLAY_URL,
    separateTarget: true,
  },
  {
    name: "dsn enable",
    command: dsnEnableCommand,
    read: (parsed) => {
      const { input } = parsed as {
        input: {
          target: ParsedTarget;
          key: { id: string } | { name: string };
          warnings: readonly string[];
          baseUrl?: string;
        };
      };
      return {
        target: describeTarget(input.target),
        ids: ["id" in input.key ? input.key.id : input.key.name],
        warnings: input.warnings,
        ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
      };
    },
    slashTarget: "project",
    multiple: false,
    optional: false,
    // Client keys have no URL of their own
    separateTarget: true,
  },
];

/** Context Stricli passes to the parsers and resolvers. */
const CONTEXT = { cwd: "/tmp", commandPrefix: ["sentry"] };

function positionalOf(command: unknown): unknown {
  return (command as { parameters: { positional: unknown } }).parameters
    .positional;
}

/** Parse `args` with the command's positional, as Stricli would. */
function bind(command: unknown, args: readonly string[]): unknown[] {
  return applyBoundPositionals(args, positionalOf(command), CONTEXT);
}

function parseWith(entry: IdCommand, args: readonly string[]): Reading {
  const [bound] = bind(entry.command, [...args, ...(entry.trailing ?? [])]);
  expect(bound).toBeInstanceOf(BoundPositional);
  return entry.read((bound as BoundPositional<unknown, unknown>).parsed);
}

function parseError(command: unknown, args: readonly string[]): unknown {
  try {
    bind(command, args);
  } catch (error) {
    return error;
  }
  throw new Error(`Expected ${args.join(" ")} to fail to parse`);
}

/** The IDs a command reads for `ids`, plus its trailing arguments. */
function idsOf(entry: IdCommand, ...ids: string[]): string[] {
  return [...ids, ...(entry.trailing ?? [])];
}

/** Thrown by the stubbed `applySentryUrlContext`, to stop resolving there. */
class UrlApplied extends Error {}

let applyUrl: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  applyUrl = vi
    .spyOn(sentryUrlParser, "applySentryUrlContext")
    .mockImplementation(() => {
      throw new UrlApplied();
    });
  return () => applyUrl.mockRestore();
});

describe.each(ID_COMMANDS)("$name", (entry) => {
  test("a bare ID auto-detects the target", () => {
    expect(parseWith(entry, [ID])).toEqual({
      target: "auto",
      ids: idsOf(entry, ID),
      warnings: [],
    });
  });

  test("<x>/<id> names the org, or the project when one is needed", () => {
    expect(parseWith(entry, [`my-org/${ID}`]).target).toBe(
      entry.slashTarget === "org" ? "org:my-org" : "project:my-org",
    );
  });

  test("<org>/<project>/<id> names both", () => {
    expect(parseWith(entry, [`my-org/web/${ID}`])).toEqual({
      target: "my-org/web",
      ids: idsOf(entry, ID),
      warnings: [],
    });
  });

  test.runIf(entry.separateTarget)(
    "<org>/<project> <id> reads the same as <org>/<project>/<id>",
    () => {
      expect(parseWith(entry, ["my-org/web", ID])).toEqual(
        parseWith(entry, [`my-org/web/${ID}`]),
      );
    },
  );

  test.runIf(!entry.separateTarget)(
    "<org>/<project> <id> is not a target: the first argument is the ID",
    () => {
      const error = parseError(entry.command, ["my-org/web", ID, SPAN_ID]);
      expect(error).toBeInstanceOf(ArgumentParseError);
      expect((error as ArgumentParseError).exception).toBeInstanceOf(
        ContextError,
      );
    },
  );

  test.runIf(entry.separateTarget)(
    "reversed arguments are swapped back, with a warning",
    () => {
      const reading = parseWith(entry, [ID, "my-org/web"]);
      expect(reading.target).toBe("my-org/web");
      expect(reading.ids).toEqual(idsOf(entry, ID));
      expect(reading.warnings).toEqual([expect.stringMatching(REVERSED)]);
    },
  );

  test(
    entry.multiple
      ? "takes more than one ID"
      : "ignores extra arguments, with a warning",
    () => {
      const reading = parseWith(entry, [ID, ID2]);
      if (entry.multiple) {
        expect(reading.ids).toEqual([ID, ID2, ...(entry.trailing ?? [])]);
        expect(reading.warnings).toEqual([]);
      } else {
        expect(reading.ids).toEqual(idsOf(entry, ID));
        expect(reading.warnings).toEqual([expect.stringMatching(EXTRA)]);
      }
    },
  );

  test(
    entry.optional
      ? "no ID lists the auto-detected project's items"
      : "a missing ID fails to parse, before the command runs",
    () => {
      if (entry.optional) {
        expect(parseWith({ ...entry, trailing: [] }, [])).toEqual({
          target: "auto",
          ids: [],
          warnings: [],
        });
        return;
      }
      const error = parseError(entry.command, []);
      expect(error).toBeInstanceOf(ArgumentParseError);
      expect((error as ArgumentParseError).exception).toBeInstanceOf(
        ContextError,
      );
    },
  );

  test.runIf(entry.url !== undefined)(
    "a pasted URL names the org; its server is applied on resolve, not parse",
    async () => {
      const url = entry.url ?? "";
      const [bound] = bind(entry.command, [url, ...(entry.trailing ?? [])]);
      const reading = entry.read(
        (bound as BoundPositional<unknown, unknown>).parsed,
      );
      expect(reading).toMatchObject({
        target: "org:acme",
        ids: idsOf(entry, ID),
        baseUrl: SERVER,
      });
      expect(applyUrl).not.toHaveBeenCalled();

      await expect(
        (bound as BoundPositional<unknown, unknown>).resolved,
      ).rejects.toBeInstanceOf(UrlApplied);
      expect(applyUrl).toHaveBeenCalledWith(SERVER);
    },
  );

  test.runIf(entry.url === undefined)(
    "a pasted URL without this kind of ID fails to parse",
    () => {
      const error = parseError(entry.command, [TRACE_URL]);
      expect(error).toBeInstanceOf(ArgumentParseError);
    },
  );
});

/**
 * How a command takes its issues when other arguments follow them: the
 * arguments every input gets after the issues, and where its parse puts
 * the issues.
 */
type IssueShape = {
  readonly trailing: readonly string[];
  readonly issuesOf: (parsed: unknown) => unknown;
};

/** `issue comment <issue> <text...>` */
const COMMENT_SHAPE: IssueShape = {
  trailing: ["Started", "after", "the", "deploy"],
  issuesOf: (parsed) => (parsed as { issue: unknown }).issue,
};

/** `<issue>... <value>`, such as `issue assign CLI-1 @me` */
const ISSUES_WITH_VALUE_SHAPE = (value: string): IssueShape => ({
  trailing: [value],
  issuesOf: (parsed) => (parsed as { issues: unknown }).issues,
});

type IssueCommand = readonly [string, unknown, IssueShape?];

/** Commands that take one issue, through `issuePositional` or alike. */
const ISSUE_COMMANDS: readonly [IssueCommand, ...IssueCommand[]] = [
  ["issue events", issueEventsCommand],
  ["issue plan", issuePlanCommand],
  ["issue tags", issueTagsCommand],
  ["issue activity", issueActivityCommand],
  ["issue related", issueRelatedCommand],
  ["issue user-reports", issueUserReportsCommand],
  ["issue comment", issueCommentCommand, COMMENT_SHAPE],
  ["issue link", issueLinkCommand],
  ["issue unlink", issueUnlinkCommand],
  ["event list", eventListCommand],
  ["feedback view", feedbackViewCommand],
  ["feedback resolve", feedbackResolveCommand],
  ["feedback spam", feedbackSpamCommand],
  ["feedback unresolve", feedbackUnresolveCommand],
];

const ISSUE_INPUTS = [
  "CLI-K9",
  "my-org/CLI-K9",
  "my-org/web/CLI-K9",
  "123456",
  "my-org/123456",
  "@latest",
  "my-org/@most_frequent",
  `${SERVER}/organizations/acme/issues/123456/`,
  // Text with spaces cannot be an identifier: it is a search
  "login timeout",
];

/** What a command parsed from its first positional, and its issues. */
function bindIssues(
  command: unknown,
  inputs: readonly string[],
  // `test.each` widens a table's optional column to `unknown`
  shapeColumn?: unknown,
) {
  const shape = shapeColumn as IssueShape | undefined;
  const [bound] = bind(command, [...inputs, ...(shape?.trailing ?? [])]);
  expect(bound).toBeInstanceOf(BoundPositional);
  const positional = bound as BoundPositional<unknown, unknown>;
  return {
    // A getter: reading `resolved` starts the resolver
    get resolved() {
      return positional.resolved;
    },
    parsed: shape ? shape.issuesOf(positional.parsed) : positional.parsed,
  };
}

/** The issue argument a command parsed, from its first positional. */
function parseIssue(command: unknown, input: string, shape?: unknown) {
  return bindIssues(command, [input], shape);
}

describe("issue arguments", () => {
  const [[, reference], ...others] = ISSUE_COMMANDS;

  test.each(
    ISSUE_INPUTS.flatMap((input) =>
      others.map(
        ([name, command, shape]) => [input, name, command, shape] as const,
      ),
    ),
  )(
    "%s reads the same in %s as in issue events",
    (input, _name, command, shape) => {
      expect(parseIssue(command, input, shape).parsed).toEqual(
        parseIssue(reference, input).parsed,
      );
    },
  );

  test("text with spaces is a search", () => {
    expect(parseIssue(reference, "login timeout").parsed).toMatchObject({
      parsed: { type: "search", query: "login timeout" },
    });
  });

  test.each(ISSUE_COMMANDS)(
    "%s applies a pasted issue URL's server on resolve, not parse",
    async (_name, command, shape) => {
      const bound = parseIssue(
        command,
        `${SERVER}/organizations/acme/issues/123456/`,
        shape,
      );
      expect(bound.parsed).toMatchObject({ baseUrl: SERVER });
      expect(applyUrl).not.toHaveBeenCalled();

      await expect(bound.resolved).rejects.toBeInstanceOf(UrlApplied);
      expect(applyUrl).toHaveBeenCalledWith(SERVER);
    },
  );
});

/**
 * Commands that take several issues, through `issuesPositional`: each in
 * any form the single-issue commands take.
 */
const MULTI_ISSUE_COMMANDS: readonly IssueCommand[] = [
  ["issue view", issueViewCommand],
  ["issue explain", issueExplainCommand],
  ["issue merge", issueMergeCommand],
  ["issue resolve", issueResolveCommand],
  ["issue unresolve", issueUnresolveCommand],
  ["issue archive", archiveCommand],
  ["issue assign", issueAssignCommand, ISSUES_WITH_VALUE_SHAPE("@me")],
  ["issue unassign", issueUnassignCommand],
  ["issue prioritize", issuePrioritizeCommand, ISSUES_WITH_VALUE_SHAPE("high")],
];

describe.each(MULTI_ISSUE_COMMANDS)("%s", (name, command, shape) => {
  /** The issues the command parsed. */
  const parseIssues = (args: readonly string[]) =>
    bindIssues(command, args, shape).parsed as readonly { text: string }[];

  const [[, reference]] = ISSUE_COMMANDS;

  test("reads each issue as issue events does", () => {
    expect(parseIssues(ISSUE_INPUTS)).toEqual(
      ISSUE_INPUTS.map((input) => parseIssue(reference, input).parsed),
    );
  });

  test("splits IDs pasted into one argument", () => {
    expect(parseIssues(["CLI-1\nCLI-2 CLI-3"]).map(({ text }) => text)).toEqual(
      ["CLI-1", "CLI-2", "CLI-3"],
    );
  });

  test("takes search text next to IDs", () => {
    expect(
      parseIssues(["login timeout", "CLI-1"]).map(({ text }) => text),
    ).toEqual(["login timeout", "CLI-1"]);
  });

  test("a malformed issue fails to parse, before the command runs", () => {
    const error = parseError(command, [
      "CLI-1",
      "my-org/",
      ...((shape as IssueShape | undefined)?.trailing ?? []),
    ]);
    expect(error).toBeInstanceOf(ArgumentParseError);
  });

  // `issue merge` counts the issues itself, `--into` included
  test.runIf(name !== "issue merge")(
    "a missing issue fails to parse, before the command runs",
    () => {
      const error = parseError(command, []);
      expect(error).toBeInstanceOf(ArgumentParseError);
      expect((error as ArgumentParseError).exception).toBeInstanceOf(
        ContextError,
      );
    },
  );
});

/** The issue commands, whose help says an issue can be search text. */
const ISSUE_HELP_COMMANDS = [
  ...ISSUE_COMMANDS.filter(([name]) => !name.startsWith("feedback ")),
  ...MULTI_ISSUE_COMMANDS,
].map(([name, command]) => [name, command] as const);

describe.each(ISSUE_HELP_COMMANDS)("%s --help", (name, command) => {
  const { fullDescription, positionals } = buildCommandInfo(
    command as Command,
    `sentry ${name}`,
  );

  test("says the issue can be quoted search text", () => {
    expect(positionals[0]?.brief).toContain("quoted search text");
  });

  test.runIf(fullDescription?.includes("Issue formats:"))(
    "lists search text with the other issue formats",
    () => {
      expect(fullDescription).toMatch(/^ {2}"<text>" +- Search text/m);
    },
  );
});

/**
 * Commands that take one dashboard, through `dashboardArguments` or alike:
 * `[<org/project>] <dashboard-id-or-title>`.
 */
type DashboardCommand = {
  readonly name: string;
  readonly command: unknown;
  /** Arguments every input gets after the dashboard, such as a widget title */
  readonly trailing?: readonly string[];
  /** How many arguments the dashboard may take, if fewer than any */
  readonly maxArgs?: number;
  /**
   * Whether a lone trailing value is read as the dashboard: the widget
   * commands' deprecated `--index`/`--title` form takes only the dashboard
   */
  readonly loneTrailingIsDashboard?: boolean;
};

/** The command the others must read dashboards like */
const DASHBOARD_VIEW: DashboardCommand = {
  name: "dashboard view",
  command: dashboardViewCommand,
};

const DASHBOARD_COMMANDS: readonly DashboardCommand[] = [
  DASHBOARD_VIEW,
  // The last argument is the revision ID
  {
    name: "dashboard restore",
    command: dashboardRestoreCommand,
    trailing: ["3"],
  },
  { name: "dashboard revisions", command: dashboardRevisionsCommand },
  // The last argument is the widget
  {
    name: "dashboard widget edit",
    command: widgetEditCommand,
    trailing: ["0"],
    loneTrailingIsDashboard: true,
  },
  {
    name: "dashboard widget delete",
    command: widgetDeleteCommand,
    trailing: ["0"],
    loneTrailingIsDashboard: true,
  },
  // The last argument is the widget title, and there are at most three
  {
    name: "dashboard widget add",
    command: widgetAddCommand,
    trailing: ["My Widget"],
    maxArgs: 2,
  },
];

const DASHBOARD_URL = `${SERVER}/organizations/acme/dashboard/42/`;

const DASHBOARD_INPUTS: readonly (readonly string[])[] = [
  ["42"],
  ["My Dashboard"],
  ["my-org/42"],
  ["my-org/web/42"],
  ["my-org/", "42"],
  ["my-org", "42"],
  ["my-org/web", "42"],
  ["my-org/", "My Dashboard"],
  // A bare word before a title: an org, or the start of the title
  ["My", "Dashboard"],
  // After a target, the rest of the arguments are one title
  ["my-org/", "My", "Dashboard"],
  ["42", "my-org/"],
  ["42", "43"],
  [DASHBOARD_URL],
  [`${SERVER}/organizations/acme/dashboards/`, "Errors"],
];

/** A parsed dashboard argument, without what is particular to a command. */
function parseDashboard(
  entry: DashboardCommand,
  args: readonly string[],
): Record<string, unknown> {
  const [bound] = bind(entry.command, [...args, ...(entry.trailing ?? [])]);
  expect(bound).toBeInstanceOf(BoundPositional);
  // Drop the trailing value (widget, widget title, revision ID) a command
  // reads, and the raw arguments the widget commands keep
  const {
    title: _title,
    revision: _revision,
    widget: _widget,
    args: _args,
    ...input
  } = (bound as BoundPositional<Record<string, unknown>, unknown>).parsed;
  return {
    ...input,
    // Warnings name the command's own usage
    warnings: (input["warnings"] as readonly string[]).map((warning) =>
      warning.replace(/ Expected: .*$/s, ""),
    ),
  };
}

describe("dashboard arguments", () => {
  test.each(
    DASHBOARD_INPUTS.flatMap((args) =>
      DASHBOARD_COMMANDS.slice(1)
        .filter((entry) => args.length <= (entry.maxArgs ?? args.length))
        .map((entry) => [args.join(" "), entry.name, args, entry] as const),
    ),
  )(
    "%s reads the same in %s as in dashboard view",
    (_input, _name, args, entry) => {
      expect(parseDashboard(entry, args)).toEqual(
        parseDashboard(DASHBOARD_VIEW, args),
      );
    },
  );

  test.each([
    [["42"], { ref: "42", target: { type: "auto-detect" } }],
    [
      ["My Dashboard"],
      { ref: "My Dashboard", target: { type: "auto-detect" } },
    ],
    [["my-org/42"], { ref: "42", target: { type: "org-all", org: "my-org" } }],
    [
      ["my-org/web", "42"],
      {
        ref: "42",
        target: { type: "explicit", org: "my-org", project: "web" },
      },
    ],
    [
      ["my-org/", "My", "Dashboard"],
      { ref: "My Dashboard", target: { type: "org-all", org: "my-org" } },
    ],
    [
      ["My", "Dashboard"],
      {
        ref: "Dashboard",
        target: { type: "org-all", org: "My" },
        orgOrTitle: { org: "My", title: "My Dashboard" },
      },
    ],
  ])("dashboard view reads %j as %j", (args, expected) => {
    expect(parseDashboard(DASHBOARD_VIEW, args)).toMatchObject(expected);
  });

  test("reversed arguments are swapped back, with a warning", () => {
    expect(parseDashboard(DASHBOARD_VIEW, ["42", "my-org/"])).toEqual({
      ref: "42",
      target: { type: "org-all", org: "my-org" },
      warnings: [expect.stringMatching(REVERSED)],
    });
  });

  test("extra arguments after an ID are ignored, with a warning", () => {
    expect(parseDashboard(DASHBOARD_VIEW, ["42", "43"])).toMatchObject({
      ref: "42",
      warnings: [expect.stringMatching(EXTRA)],
    });
  });

  test.each(DASHBOARD_COMMANDS)(
    "$name: a missing dashboard fails to parse, before the command runs",
    (entry) => {
      const error = parseError(
        entry.command,
        entry.loneTrailingIsDashboard ? [] : [...(entry.trailing ?? [])],
      );
      expect(error).toBeInstanceOf(ArgumentParseError);
    },
  );

  test.each(DASHBOARD_COMMANDS)(
    "$name: a pasted URL's server is applied on resolve, not parse",
    async (entry) => {
      const [bound] = bind(entry.command, [
        DASHBOARD_URL,
        ...(entry.trailing ?? []),
      ]);
      const parsed = (bound as BoundPositional<unknown, unknown>).parsed;
      expect(parsed).toMatchObject({
        ref: "42",
        target: { type: "org-all", org: "acme" },
        baseUrl: SERVER,
      });
      expect(applyUrl).not.toHaveBeenCalled();

      await expect(
        (bound as BoundPositional<unknown, unknown>).resolved,
      ).rejects.toBeInstanceOf(UrlApplied);
      expect(applyUrl).toHaveBeenCalledWith(SERVER);
    },
  );

  test("widget add takes its last argument as the widget title", () => {
    const [bound] = bind(widgetAddCommand, ["my-org/", "42", "My Widget"]);
    expect((bound as BoundPositional<unknown, unknown>).parsed).toMatchObject({
      ref: "42",
      target: { type: "org-all", org: "my-org" },
      title: "My Widget",
    });
  });

  test("widget add with more than three arguments fails to parse", () => {
    const error = parseError(widgetAddCommand, [
      "my-org/",
      "My",
      "Dashboard",
      "My Widget",
    ]);
    expect(error).toBeInstanceOf(ArgumentParseError);
  });
});

/**
 * `dashboard list` takes a target and a title filter, not a dashboard: a
 * bare word is a filter, and so is what follows `<org>/<project>/`.
 */
describe("dashboard list arguments", () => {
  function parseList(args: readonly string[]): unknown {
    const [bound] = bind(dashboardListCommand, args);
    expect(bound).toBeInstanceOf(BoundPositional);
    return (bound as BoundPositional<unknown, unknown>).parsed;
  }

  test.each([
    [[], { target: { type: "auto-detect" } }],
    [["Errors"], { target: { type: "auto-detect" }, titleFilter: "Errors" }],
    [["my-org/"], { target: { type: "org-all", org: "my-org" } }],
    [
      ["my-org/", "My", "Dashboard"],
      {
        target: { type: "org-all", org: "my-org" },
        titleFilter: "My Dashboard",
      },
    ],
    [
      ["my-org", "Errors"],
      { target: { type: "org-all", org: "my-org" }, titleFilter: "Errors" },
    ],
    [
      ["my-org/web/Err*"],
      {
        target: { type: "explicit", org: "my-org", project: "web" },
        titleFilter: "Err*",
      },
    ],
  ])("reads %j as %j", (args, expected) => {
    expect(parseList(args)).toMatchObject(expected);
  });

  test("a dashboard URL fails to parse, suggesting dashboard view", () => {
    const error = parseError(dashboardListCommand, [DASHBOARD_URL]);
    expect(error).toBeInstanceOf(ArgumentParseError);
    expect(String((error as ArgumentParseError).exception)).toContain(
      "sentry dashboard view acme/ 42",
    );
  });
});

/**
 * Commands that take `[<org>/]<name>` of an item in an org: a release's
 * version, or the name of a team or token to create.
 */
const ORG_NAME_COMMANDS: readonly (readonly [string, unknown])[] = [
  ["release view", releaseViewCommand],
  ["release archive", releaseArchiveCommand],
  ["release commits", releaseCommitsCommand],
  ["release create", releaseCreateCommand],
  ["release delete", releaseDeleteCommand],
  ["release deploy", releaseDeployCommand],
  ["release deploys", releaseDeploysCommand],
  ["release finalize", releaseFinalizeCommand],
  ["release restore", releaseRestoreCommand],
  ["release set-commits", releaseSetCommitsCommand],
  ["team create", teamCreateCommand],
  ["token create", tokenCreateCommand],
];

describe.each(ORG_NAME_COMMANDS)("%s", (_name, command) => {
  test.each([
    ["1.0.0", { name: "1.0.0" }],
    ["my-org/1.0.0", { org: "my-org", name: "1.0.0" }],
    // A prefix that is not a lowercase slug is part of the name
    ["sentry-cli@2.0.0", { name: "sentry-cli@2.0.0" }],
    ["My Token/prod", { name: "My Token/prod" }],
    ["my-org/feature/x", { org: "my-org", name: "feature/x" }],
  ])("parses %s before the command runs", (input, expected) => {
    const [bound] = bind(command, [input]);
    expect(bound).toBeInstanceOf(BoundPositional);
    expect((bound as BoundPositional<unknown, unknown>).parsed).toEqual(
      expected,
    );
  });

  test("a blank name, or an org alone, fails to parse", () => {
    expect(() => bind(command, ["  "])).toThrow(ContextError);
    expect(() => bind(command, ["my-org/"])).toThrow(ContextError);
  });
});

/** Commands that take `[<org>/]<id>` with an org-scoped ID that is not hex. */
const ORG_ID_COMMANDS: readonly (readonly [string, unknown, string])[] = [
  ["agent-conversation view", agentConversationViewCommand, "conv-1"],
  ["integration delete", integrationDeleteCommand, "42"],
  ["token delete", tokenDeleteCommand, "7"],
];

/** The org and ID a command parsed from `[<org>/]<id>`. */
function parseOrgId(command: unknown, args: readonly string[]) {
  const [bound] = bind(command, args);
  expect(bound).toBeInstanceOf(BoundPositional);
  const parsed = (bound as BoundPositional<unknown, unknown>).parsed as {
    readonly org: { readonly org?: string };
    readonly conversationId?: string;
    readonly id?: string;
  };
  return { org: parsed.org.org, id: parsed.conversationId ?? parsed.id };
}

describe.each(ORG_ID_COMMANDS)("%s", (name, command, id) => {
  test("a bare ID auto-detects the org", () => {
    expect(parseOrgId(command, [id])).toEqual({ org: undefined, id });
  });

  test("<org>/<id> and <org> <id> name the org", () => {
    expect(parseOrgId(command, [`my-org/${id}`])).toEqual({
      org: "my-org",
      id,
    });
    expect(parseOrgId(command, ["my-org", id])).toEqual({ org: "my-org", id });
  });

  // A token name may hold a slash, so `my-org/web/7` names `web/7`
  // (token/delete.test.ts)
  test.skipIf(name === "token delete")(
    "a project fails to parse: the ID is org-scoped",
    () => {
      const error = parseError(command, [`my-org/web/${id}`]);
      expect(error).toBeInstanceOf(ArgumentParseError);
      expect((error as ArgumentParseError).exception).toBeInstanceOf(
        ValidationError,
      );
    },
  );

  test("a missing ID fails to parse, before the command runs", () => {
    const error = parseError(command, []);
    expect(error).toBeInstanceOf(ArgumentParseError);
    expect((error as ArgumentParseError).exception).toBeInstanceOf(
      ContextError,
    );
  });

  test("a second ID fails to parse rather than being ignored", () => {
    const error = parseError(command, ["my-org", id, id]);
    expect(error).toBeInstanceOf(ArgumentParseError);
    expect((error as ArgumentParseError).exception).toBeInstanceOf(
      ValidationError,
    );
  });
});

/** Commands that take an org and nothing else, and where it goes. */
const ORG_COMMANDS: readonly (readonly [string, unknown, readonly string[]])[] =
  [
    ["org view", orgViewCommand, []],
    ["token list", tokenListCommand, []],
    ["trial list", trialListCommand, []],
    // The trial name comes first
    ["trial start", trialStartCommand, ["seer"]],
  ];

/** Parse `args` with an org command's positional, run as `sentry <name>`. */
function bindOrg(name: string, command: unknown, args: readonly string[]) {
  const [bound] = applyBoundPositionals(args, positionalOf(command), {
    ...CONTEXT,
    commandPrefix: ["sentry", ...name.split(" ")],
  });
  expect(bound).toBeInstanceOf(BoundPositional);
  return bound as BoundPositional<unknown, unknown>;
}

/** The org a command parsed: none to auto-detect, and a URL's server. */
function orgOf(bound: BoundPositional<unknown, unknown>) {
  const parsed = bound.parsed as { readonly org?: unknown };
  // `trial start` has the trial name besides the org
  return "name" in (bound.parsed as object) ? parsed.org : parsed;
}

describe.each(ORG_COMMANDS)("%s", (name, command, before) => {
  test("no org auto-detects it", () => {
    expect(orgOf(bindOrg(name, command, before))).toEqual({});
  });

  test.each(["my-org", "my-org/", "my-org\nappended notes"])(
    "%j names the org",
    (org) => {
      expect(orgOf(bindOrg(name, command, [...before, org]))).toEqual({
        org: "my-org",
      });
    },
  );

  test("a project fails to parse: only an org is taken", () => {
    expect(() => bindOrg(name, command, [...before, "my-org/web"])).toThrow(
      /takes no project/,
    );
  });

  test("a pasted URL names the org; its server is applied on resolve, not parse", async () => {
    const bound = bindOrg(name, command, [
      ...before,
      `${SERVER}/organizations/acme/`,
    ]);
    expect(orgOf(bound)).toEqual({ org: "acme", baseUrl: SERVER });
    expect(applyUrl).not.toHaveBeenCalled();

    await expect(bound.resolved).rejects.toBeInstanceOf(UrlApplied);
    expect(applyUrl).toHaveBeenCalledWith(SERVER);
  });
});

const ORG_URL = `${SERVER}/organizations/acme/`;

/**
 * Commands that take an optional `[<org>/][<project>]` target, then other
 * positionals of their own.
 */
const TARGET_THEN_POSITIONALS: readonly {
  readonly name: string;
  readonly command: unknown;
  /** Arguments that name org `acme` */
  readonly args: readonly string[];
  /** The org the command parsed */
  readonly org: (parsed: unknown) => string | undefined;
  /** Arguments that fail to parse */
  readonly invalid: readonly string[];
  /** Whether the target may be a pasted Sentry URL */
  readonly url: boolean;
}[] = [
  {
    name: "dashboard create",
    command: dashboardCreateCommand,
    args: ["acme/", "My", "Dashboard"],
    org: (parsed) => (parsed as { target: ParsedTarget }).target.org,
    // No title
    invalid: [],
    url: true,
  },
  {
    name: "project create",
    command: projectCreateCommand,
    args: ["acme/web:node", "acme/api:python"],
    org: (parsed) => (parsed as { explicitOrg?: string }).explicitOrg,
    // No platform
    invalid: ["acme/web"],
    url: false,
  },
];

describe.each(TARGET_THEN_POSITIONALS)("$name", (entry) => {
  test("parses its arguments before the command runs", () => {
    const [bound] = bind(entry.command, entry.args);
    expect(bound).toBeInstanceOf(BoundPositional);
    expect(entry.org((bound as BoundPositional<unknown, unknown>).parsed)).toBe(
      "acme",
    );
  });

  test("invalid arguments fail to parse, before the command runs", () => {
    expect(parseError(entry.command, entry.invalid)).toBeInstanceOf(
      ArgumentParseError,
    );
  });

  test.runIf(entry.url)(
    "a pasted URL names the org; its server is applied on resolve, not parse",
    async () => {
      const [, ...rest] = entry.args;
      const [bound] = bind(entry.command, [ORG_URL, ...rest]);
      // Reading `resolved` starts the resolver, so only read `parsed` first
      const value = bound as BoundPositional<unknown, unknown>;
      expect(entry.org(value.parsed)).toBe("acme");
      expect(value.parsed).toMatchObject({ baseUrl: SERVER });
      expect(applyUrl).not.toHaveBeenCalled();

      await expect(value.resolved).rejects.toBeInstanceOf(UrlApplied);
      expect(applyUrl).toHaveBeenCalledWith(SERVER);
    },
  );
});

/** Commands that take an `<org>/<project>/<rule-id-or-name>` issue alert. */
const ISSUE_RULE_COMMANDS: readonly (readonly [string, unknown])[] = [
  ["alert issues view", alertIssuesViewCommand],
  ["alert issues delete", alertIssuesDeleteCommand],
  ["alert issues edit", alertIssuesEditCommand],
];

/** Commands that take an `<org>/<rule-id-or-name>` metric alert. */
const METRIC_RULE_COMMANDS: readonly (readonly [string, unknown])[] = [
  ["alert metrics view", alertMetricsViewCommand],
  ["alert metrics delete", alertMetricsDeleteCommand],
  ["alert metrics edit", alertMetricsEditCommand],
];

/** Alert commands whose first argument is an `[<org>/][<project>]` target. */
const ALERT_TARGET_COMMANDS: readonly (readonly [string, unknown])[] = [
  ["alert issues create", alertIssuesCreateCommand],
  ["alert metrics create", alertMetricsCreateCommand],
  ["alert metrics list", alertMetricsListCommand],
];

const PROJECT_SETTINGS_URL = `${SERVER}/settings/acme/projects/web/`;

/** The parsed value of a command's first positional. */
function parsedOf(command: unknown, input: string): unknown {
  const [bound] = bind(command, [input]);
  expect(bound).toBeInstanceOf(BoundPositional);
  return (bound as BoundPositional<unknown, unknown>).parsed;
}

describe.each(ISSUE_RULE_COMMANDS)("%s", (_name, command) => {
  test.each([
    ["42", { ref: "42", target: { type: "auto-detect" } }],
    [
      "my-org/web/High error rate",
      {
        ref: "High error rate",
        target: { type: "explicit", org: "my-org", project: "web" },
      },
    ],
    [
      "my-org/web/Errors/5xx",
      {
        ref: "Errors/5xx",
        target: { type: "explicit", org: "my-org", project: "web" },
      },
    ],
    // One slug before the rule is the project
    [
      "web/High error rate",
      {
        ref: "High error rate",
        target: { type: "project-search", projectSlug: "web" },
      },
    ],
  ])("parses %s before the command runs", (input, expected) => {
    expect(parsedOf(command, input)).toEqual(expected);
  });

  test.each(["my-org/web/", "  "])("%s fails to parse", (input) => {
    expect(() => bind(command, [input])).toThrow(ContextError);
  });
});

describe.each(METRIC_RULE_COMMANDS)("%s", (_name, command) => {
  test.each([
    ["42", { ref: "42", target: { type: "auto-detect" } }],
    [
      "my-org/High error rate",
      { ref: "High error rate", target: { type: "org-all", org: "my-org" } },
    ],
    // Everything after the org is the rule
    [
      "my-org/web/42",
      { ref: "web/42", target: { type: "org-all", org: "my-org" } },
    ],
  ])("parses %s before the command runs", (input, expected) => {
    expect(parsedOf(command, input)).toEqual(expected);
  });

  test.each(["my-org/", "  "])("%s fails to parse", (input) => {
    expect(() => bind(command, [input])).toThrow(ContextError);
  });
});

/** `alert metrics create` takes the rule name, query and a trigger next. */
function alertTargetArgs(command: unknown, target: string): string[] {
  return command === alertMetricsCreateCommand
    ? [target, "Rule", "event.type:error", '{"alertThreshold":1}']
    : [target];
}

describe.each(ALERT_TARGET_COMMANDS)("%s", (name, command) => {
  test.each([
    ["my-org/", { type: "org-all", org: "my-org" }],
    ["my-org/web", { type: "explicit", org: "my-org", project: "web" }],
    ["web", { type: "project-search", projectSlug: "web" }],
  ])("parses the target %s before the command runs", (input, expected) => {
    const [bound] = bind(command, alertTargetArgs(command, input));
    expect(bound).toBeInstanceOf(BoundPositional);
    const parsed = (bound as BoundPositional<unknown, unknown>).parsed;
    // List targets wrap the parsed target with the name filter, and
    // `alert metrics create` reads it with the arguments after it
    const target =
      command === alertMetricsListCommand
        ? (parsed as { parsed: unknown }).parsed
        : command === alertMetricsCreateCommand
          ? (parsed as { target: unknown }).target
          : parsed;
    expect(target).toEqual(expected);
  });

  test("applies a pasted URL's server on resolve, not parse", async () => {
    // Target resolvers name the running command in usage hints
    const [bound] = applyBoundPositionals(
      alertTargetArgs(command, PROJECT_SETTINGS_URL),
      positionalOf(command),
      { ...CONTEXT, commandPrefix: ["sentry", ...name.split(" ")] },
    );
    expect(applyUrl).not.toHaveBeenCalled();
    await expect(
      (bound as BoundPositional<unknown, unknown>).resolved,
    ).rejects.toBeInstanceOf(UrlApplied);
    expect(applyUrl).toHaveBeenCalledWith(SERVER);
  });
});
