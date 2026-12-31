/**
 * Output schemas of the `sentry issue` commands.
 */

import {
  vGetOrganizationIssueResponse,
  vGetOrganizationIssueTagResponse,
} from "@sentry/api/valibot";
import {
  array,
  boolean,
  description,
  type InferOutput,
  looseObject,
  nullable,
  number,
  object,
  optional,
  partial,
  pick,
  picklist,
  pipe,
  string,
  union,
  unknown,
} from "valibot";
import type { ResolveStatusDetails } from "../lib/api/issues.js";
import type { SentryEvent } from "../types/index.js";
import {
  type CodeChange,
  type PullRequestLink,
  RootCauseSchema,
  type SingleRunStop,
  type SolutionArtifact,
} from "../types/seer.js";
import { opaque } from "./output.js";

/**
 * Valibot schema describing the key fields of a {@link SentryIssue} for JSON output.
 *
 * This is a documentation-oriented schema — it describes the commonly-available
 * fields that appear in `--json` output, used by the help system and SKILL.md
 * generation to inform agents and users about available `--fields` selections.
 *
 * Not a validation schema — the actual API response may include additional
 * SDK-derived fields not listed here. Fields listed as optional may still be
 * present in most responses; optionality reflects the TypeScript type.
 */
/**
 * Derived from the auto-generated `vGetOrganizationIssueResponse` schema.
 *
 * The generated schema makes all API-documented fields required. We widen it
 * with `.partial()` so only the core identifiers (id, shortId, title) are
 * required — matching how the CLI uses partial API responses and test mocks.
 * Extra fields not in the OpenAPI spec (substatus, priority, isUnhandled,
 * seerFixabilityScore) are added via `.extend()`.
 */
export const SentryIssueSchema = pipe(
  looseObject({
    ...partial(
      pick(vGetOrganizationIssueResponse, [
        "id",
        "shortId",
        "title",
        "culprit",
        "count",
        "userCount",
        "firstSeen",
        "lastSeen",
        "level",
        "status",
        "permalink",
        "project",
        "metadata",
        "assignedTo",
      ]),
    ).entries,
    id: pipe(string(), description("Numeric issue ID")),
    shortId: pipe(
      string(),
      description("Human-readable short ID (e.g. PROJ-ABC)"),
    ),
    title: pipe(string(), description("Issue title")),
    priority: optional(pipe(string(), description("Triage priority"))),
    platform: optional(pipe(string(), description("Platform"))),
    substatus: optional(
      pipe(nullable(string()), description("Issue substatus")),
    ),
    isUnhandled: optional(
      pipe(boolean(), description("Whether the issue is unhandled")),
    ),
    seerFixabilityScore: optional(
      pipe(nullable(number()), description("Seer AI fixability score (0-1)")),
    ),
  }),
  description("Sentry issue"),
);

const nullableString = (text: string) =>
  pipe(nullable(string()), description(text));

/**
 * Fields `issue view` adds to the issue in its JSON output. The command's
 * data type (`SingleIssueViewData`) is derived from them.
 */
export const IssueViewOutputFields = object({
  event: pipe(
    nullable(opaque<SentryEvent>()),
    description(
      "Latest event for the issue (full detail). Select named fields with " +
        "`--fields event.id,event.title` to avoid pulling the whole payload; " +
        "the `request` entry may include live session data.",
    ),
  ),
  org: pipe(nullable(string()), description("Organization slug")),
  replayIds: pipe(array(string()), description("Related Session Replay IDs")),
  trace: pipe(
    nullable(
      object({
        traceId: pipe(string(), description("Trace ID from the latest event")),
        spans: pipe(array(unknown()), description("Span tree data")),
      }),
    ),
    description("Trace context from the latest event's span tree"),
  ),
  seer: optional(
    pipe(
      nullable(
        object({
          status: pipe(string(), description("Seer run status")),
          rootCause: pipe(
            nullable(string()),
            description("Root cause Seer found, if any"),
          ),
          solution: pipe(
            nullable(string()),
            description("One-line summary of Seer's fix plan, if any"),
          ),
          failureReason: pipe(
            nullable(string()),
            description("Why the run failed, such as out_of_credits"),
          ),
        }),
      ),
      description(
        "The issue's existing Seer analysis; null when it has none. Fetched only when --fields names it, and never starts a run",
      ),
    ),
  ),
  externalIssues: optional(
    pipe(
      array(
        object({
          serviceType: pipe(string(), description("Sentry App slug")),
          displayName: string(),
          webUrl: string(),
        }),
      ),
      description(
        "Tickets linked through Sentry Apps. Fetched only when --fields names it",
      ),
    ),
  ),
  relatedIssues: optional(
    pipe(
      nullable(
        object({
          issues: pipe(
            array(
              object({
                id: pipe(string(), description("Numeric issue ID")),
                shortId: pipe(string(), description("Issue short ID")),
                title: pipe(string(), description("Issue title")),
                project: nullableString("Project slug"),
                status: nullableString("Issue status"),
                lastSeen: nullableString("When the issue was last seen"),
                permalink: nullableString("Issue URL"),
                relations: pipe(
                  array(
                    object({
                      type: pipe(string(), description("Relation type")),
                      score: optional(
                        pipe(
                          number(),
                          description(
                            "How similar the stack traces are, from 0 to 1. Only for similar_stacktrace",
                          ),
                        ),
                      ),
                    }),
                  ),
                  description("How the issue is related, one entry per type"),
                ),
              }),
            ),
            description("Related issues, those related in more ways first"),
          ),
          types: pipe(
            array(
              object({
                type: pipe(string(), description("Relation type")),
                status: pipe(
                  string(),
                  description(
                    "ok: checked. not_applicable: it doesn't apply to this issue. unavailable: Sentry couldn't check it",
                  ),
                ),
                detail: optional(
                  pipe(string(), description("Why the type wasn't checked")),
                ),
              }),
            ),
            description("Whether Sentry checked each relation type"),
          ),
        }),
      ),
      description(
        "Issues related to this one, such as duplicates; null when they couldn't be loaded. Fetched only with --related or when --fields names it",
      ),
    ),
  ),
});

/**
 * Documentation-oriented schema for `issue view` JSON output.
 *
 * The view command's jsonTransform spreads all issue fields at the top level
 * and adds {@link IssueViewOutputFields}. This schema describes that
 * flattened shape for `--help`, `sentry help issue view`, and SKILL.md field
 * table generation.
 */
export const IssueViewOutputSchema = pipe(
  looseObject({
    ...SentryIssueSchema.entries,
    ...IssueViewOutputFields.entries,
  }),
  description("Issue view output"),
);

/** A git author on a commit or pull request in the activity feed. */
const ActivityGitAuthorSchema = nullable(
  object({ name: nullable(string()), email: nullable(string()) }),
);

/**
 * One entry of `issue activity`. Raw activity data can carry share tokens,
 * integration IDs, and Seer run IDs, so only the known fields are mapped.
 */
export const IssueActivityEntrySchema = object({
  id: pipe(string(), description("Activity ID")),
  type: pipe(
    string(),
    description("Activity type, such as note, set_resolved, or assigned"),
  ),
  author: pipe(
    string(),
    description(
      "Who did it, with the channel such as (via Sentry CLI); system for Sentry itself",
    ),
  ),
  dateCreated: nullableString("When it happened (ISO 8601)"),
  commentId: nullableString("Comment ID, when it differs from the activity ID"),
  text: nullableString(
    "Comment text, or the reason, message, or summary of the activity",
  ),
  assignee: optional(
    object({
      id: string(),
      type: nullable(string()),
      name: nullable(string()),
      email: nullable(string()),
    }),
  ),
  version: optional(
    pipe(
      string(),
      description("Release the issue was resolved or regressed in"),
    ),
  ),
  ignore: optional(
    pipe(
      partial(
        object({
          duration: number(),
          count: number(),
          window: number(),
          userCount: number(),
          userWindow: number(),
          until: string(),
          untilEscalating: boolean(),
        }),
      ),
      description("Archive condition"),
    ),
  ),
  commit: optional(
    pipe(
      nullable(
        object({
          id: string(),
          message: nullableString("First line of the commit message"),
          repository: nullable(string()),
          author: ActivityGitAuthorSchema,
        }),
      ),
      description("Linked commit; null when it was deleted"),
    ),
  ),
  pullRequest: optional(
    pipe(
      nullable(
        object({
          id: string(),
          title: nullable(string()),
          repository: nullable(string()),
          author: ActivityGitAuthorSchema,
        }),
      ),
      description("Linked pull request; null when it was deleted"),
    ),
  ),
  pullRequestUrls: optional(
    pipe(array(string()), description("Pull requests Seer opened")),
  ),
  unmerge: optional(
    object({
      fingerprintCount: number(),
      source: nullable(object({ shortId: string() })),
      destination: nullable(object({ shortId: string() })),
    }),
  ),
  externalIssue: optional(
    pipe(
      object({
        title: nullable(string()),
        provider: nullable(string()),
        location: nullable(string()),
      }),
      description("Issue created in an external tracker"),
    ),
  ),
  age: optional(
    pipe(
      number(),
      description("Hours without events before Sentry auto-resolved the issue"),
    ),
  ),
  afterDays: optional(
    pipe(
      number(),
      description("Days after which Sentry marked the issue ongoing"),
    ),
  ),
});

/** An entry of `issue activity`. */
export type IssueActivityEntry = InferOutput<typeof IssueActivityEntrySchema>;

/** JSON output of `issue activity`: the issue and its activity feed. */
export const IssueActivityOutputSchema = object({
  org: pipe(string(), description("Organization slug")),
  issueId: pipe(string(), description("Numeric issue ID")),
  shortId: pipe(string(), description("Issue short ID")),
  permalink: nullableString("Issue URL"),
  activity: pipe(
    array(IssueActivityEntrySchema),
    description(
      "Entries, newest first. Each has id, type, author, dateCreated, commentId, and text, plus the fields its type sets: assignee, version, ignore, commit, pullRequest, pullRequestUrls, unmerge, externalIssue, age, or afterDays. Only comments (type note) with --comments",
    ),
  ),
});

/** Data `issue activity` emits. */
export type IssueActivityOutput = InferOutput<typeof IssueActivityOutputSchema>;

/** A legacy user report on an issue, as `issue user-reports` emits it. */
export const IssueUserReportSchema = object({
  id: pipe(string(), description("User report ID")),
  eventId: nullableString("ID of the event the report is attached to"),
  name: nullableString(
    "Name the reporter entered, or the event user's; null when Sentry only has an email or username",
  ),
  email: nullableString("Email on the report, or the event user's"),
  comments: pipe(string(), description("What the user said happened")),
  dateCreated: nullableString("When the report was sent (ISO 8601)"),
  user: pipe(
    nullable(
      object({
        id: nullable(string()),
        username: nullable(string()),
        name: nullable(string()),
        email: nullable(string()),
        ipAddress: nullable(string()),
      }),
    ),
    description("The user on the linked event; null when it has none"),
  ),
});

/** A legacy user report on an issue. */
export type IssueUserReport = InferOutput<typeof IssueUserReportSchema>;

/** JSON output of `issue tags`: the tag's top values across retained events. */
export const IssueTagsOutputSchema = object({
  ...vGetOrganizationIssueTagResponse.entries,
  totalValues: pipe(
    vGetOrganizationIssueTagResponse.entries.totalValues,
    description(
      "Total retained events, including missing tag values; not a lifetime count",
    ),
  ),
  topValues: pipe(
    vGetOrganizationIssueTagResponse.entries.topValues,
    description(
      "Up to 9 values ordered by count, with nullable counts and first/last seen timestamps",
    ),
  ),
});

/** JSON output of `issue comment`: the issue and the note posted on it. */
export const IssueCommentOutputSchema = object({
  org: pipe(string(), description("Organization slug")),
  issueId: pipe(string(), description("Numeric issue ID")),
  shortId: pipe(string(), description("Issue short ID")),
  permalink: pipe(nullable(string()), description("Issue URL")),
  note: pipe(
    object({
      id: pipe(
        string(),
        description("Comment ID, as the issue notes endpoints take it"),
      ),
      text: pipe(nullable(string()), description("Note text")),
      author: pipe(
        nullable(string()),
        description("Name, email, or username of the author"),
      ),
      dateCreated: pipe(
        nullable(string()),
        description("When the note was posted (ISO 8601)"),
      ),
    }),
    description("The posted note, in the issue's activity feed"),
  ),
});

/** Data `issue comment` emits. */
export type IssueCommentOutput = InferOutput<typeof IssueCommentOutputSchema>;

/** The `--reason` comment the issue status commands post on each issue. */
export const IssueReasonCommentFields = object({
  reasonComment: pipe(
    optional(
      object({
        status: pipe(
          picklist(["posted", "already_present", "not_posted"]),
          description(
            "posted; already_present when the same text was already on the issue; not_posted when it failed",
          ),
        ),
        text: pipe(string(), description("The comment text")),
        error: pipe(
          nullable(string()),
          description("Why it was not posted; null otherwise"),
        ),
      }),
    ),
    description("The --reason comment on the issue; omitted without --reason"),
  ),
});

/**
 * JSON output of `issue archive`, `assign`, `unassign`, `priority`, and
 * `unresolve`: the updated issue, or an array of them for several issues.
 */
export const IssueUpdateOutputSchema = pipe(
  looseObject({
    ...SentryIssueSchema.entries,
    ...IssueReasonCommentFields.entries,
  }),
  description("Updated issue"),
);

/** JSON output of `issue resolve`: the resolved issue, or an array of them. */
export const IssueResolveOutputSchema = pipe(
  looseObject({
    ...IssueUpdateOutputSchema.entries,
    resolved_in: pipe(
      optional(opaque<ResolveStatusDetails>()),
      description(
        "What --in resolved it in: inRelease, inNextRelease, or inCommit; omitted when resolved now",
      ),
    ),
  }),
  description("Resolved issue"),
);

/** JSON output of `issue link` and `issue unlink`. */
export const IssueLinkOutputSchema = object({
  org: pipe(string(), description("Organization slug")),
  issueId: pipe(string(), description("Numeric issue ID")),
  action: pipe(picklist(["link", "unlink"]), description("The operation")),
  linked: pipe(
    boolean(),
    description("Whether the external issue is linked afterwards"),
  ),
  changed: pipe(boolean(), description("Whether this run changed the link")),
  dryRun: pipe(
    optional(boolean()),
    description("True with --dry-run, when nothing was submitted"),
  ),
  externalIssue: pipe(
    object({
      id: pipe(
        optional(string()),
        description("Sentry's ID for the link, not the tracker's key"),
      ),
      identifier: pipe(
        optional(string()),
        description("Tracker key or display name"),
      ),
      url: pipe(string(), description("External issue URL")),
      provider: pipe(
        optional(string()),
        description("Integration key or Sentry App slug"),
      ),
    }),
    description("The external issue"),
  ),
});

/** Data `issue link` and `issue unlink` emit. */
export type IssueLinkOutput = InferOutput<typeof IssueLinkOutputSchema>;

/** JSON output of `issue merge`. */
export const IssueMergeOutputSchema = object({
  org: pipe(string(), description("Organization slug")),
  parent: pipe(
    object({
      shortId: pipe(string(), description("Short ID")),
      id: pipe(string(), description("Numeric issue ID")),
      url: pipe(string(), description("Issue URL")),
    }),
    description("The issue the others were merged into"),
  ),
  children: pipe(
    array(
      object({
        shortId: pipe(string(), description("Short ID")),
        id: pipe(string(), description("Numeric issue ID")),
      }),
    ),
    description("The issues merged into the parent"),
  ),
});

/** JSON output of `issue plan`: the state of Seer's fix plan. */
export const IssuePlanOutputSchema = object({
  run_id: pipe(union([string(), number()]), description("Seer run ID")),
  status: pipe(string(), description("Seer run status")),
  solution: pipe(
    nullable(opaque<SolutionArtifact["data"]>()),
    description("Seer's fix plan; null when it has none"),
  ),
  no_solution_context: pipe(
    optional(
      object({
        reason: pipe(optional(string()), description("Seer's reason")),
        root_cause: pipe(
          optional(string()),
          description("The root cause Seer analyzed"),
        ),
        files_examined: pipe(
          optional(array(string())),
          description("Files Seer examined"),
        ),
      }),
    ),
    description("Why there is no plan; only when solution is null"),
  ),
  code_changes: pipe(
    optional(array(opaque<CodeChange>())),
    description("Code changes of the run, when it made any"),
  ),
  pull_requests: pipe(
    optional(array(opaque<PullRequestLink>())),
    description("Pull requests the run opened"),
  ),
  stop: pipe(
    optional(opaque<SingleRunStop>()),
    description("Where and why the run stopped, when it stopped early"),
  ),
});

/** Data `issue plan` emits. */
export type IssuePlanOutput = InferOutput<typeof IssuePlanOutputSchema>;

/** One entry of `issue explain`: an issue and the root causes Seer found. */
export const IssueExplainOutputSchema = object({
  issue: pipe(string(), description("The issue as given on the command line")),
  org: pipe(string(), description("Organization slug")),
  issueId: pipe(string(), description("Numeric issue ID")),
  rootCauses: pipe(
    array(RootCauseSchema),
    description("Root causes Seer found"),
  ),
});
