/**
 * Issue activity, comment, and user report API functions.
 *
 * Sentry serves these from private group endpoints that `@sentry/api` has no
 * operations for, so these requests go out by hand (see
 * `MANUAL_API_REQUEST_EXCEPTIONS`).
 */

import {
  array,
  boolean,
  fallback,
  type GenericSchema,
  type InferOutput,
  looseObject,
  nullable,
  nullish,
  number,
  object,
  optional,
  pipe,
  string,
  transform,
  union,
  unknown,
} from "valibot";

import { resolveOrgRegion } from "../region.js";
import {
  apiRequestToRegion,
  type PaginatedResponse,
  paginatedResponse,
  parseLinkHeader,
} from "./infrastructure.js";

const IdSchema = union([string(), number()]);

/**
 * An optional field that reads as undefined when it has another shape, so
 * one odd activity cannot fail the whole feed.
 */
const lenient = <T extends GenericSchema>(schema: T) =>
  fallback(optional(schema), undefined);

const Text = lenient(string());
const Count = lenient(number());

/**
 * A commit or pull request linked from an activity. Sentry sends null for
 * one that was deleted.
 */
const GitLinkSchema = lenient(
  nullable(
    looseObject({
      id: IdSchema,
      message: Text,
      title: Text,
      repository: lenient(looseObject({ name: Text })),
      author: lenient(looseObject({ name: Text, email: Text })),
    }),
  ),
);

const ShortIdRefSchema = lenient(nullable(looseObject({ shortId: Text })));

/**
 * The `data` fields of the activity types the CLI shows. Raw data can carry
 * share tokens, integration IDs, and Seer run IDs, so the rest is dropped.
 */
const ActivityDataSchema = object({
  text: Text,
  message: Text,
  reason: Text,
  description: Text,
  summary: Text,
  assignee: lenient(IdSchema),
  assigneeType: Text,
  assigneeName: Text,
  assigneeEmail: Text,
  version: Text,
  ignoreDuration: Count,
  ignoreCount: Count,
  ignoreWindow: Count,
  ignoreUserCount: Count,
  ignoreUserWindow: Count,
  ignoreUntil: Text,
  ignoreUntilEscalating: lenient(boolean()),
  commit: GitLinkSchema,
  pullRequest: GitLinkSchema,
  pull_requests: lenient(
    array(
      looseObject({ pull_request: lenient(looseObject({ pr_url: Text })) }),
    ),
  ),
  fingerprints: lenient(array(unknown())),
  source: ShortIdRefSchema,
  destination: ShortIdRefSchema,
  title: Text,
  provider: Text,
  location: Text,
  age: Count,
  after_days: Count,
});

/** The data of an activity, with the fields the CLI shows. */
export type IssueActivityData = InferOutput<typeof ActivityDataSchema>;

/** An entry of an issue's activity feed, as Sentry serializes it. */
const IssueActivitySchema = looseObject({
  id: IdSchema,
  commentId: nullish(IdSchema),
  source: nullish(string()),
  type: nullish(string()),
  dateCreated: nullish(string()),
  user: lenient(
    nullable(looseObject({ name: Text, email: Text, username: Text })),
  ),
  sentry_app: lenient(nullable(looseObject({ name: Text, slug: Text }))),
  data: lenient(nullable(ActivityDataSchema)),
});

/** An entry of an issue's activity feed. Comments are `note` entries. */
export type IssueActivity = InferOutput<typeof IssueActivitySchema>;

/** A legacy user report (or crash-report feedback) on an issue. */
const UserReportSchema = looseObject({
  id: IdSchema,
  eventID: nullish(string()),
  name: nullish(string()),
  email: nullish(string()),
  comments: nullish(string()),
  dateCreated: nullish(string()),
  user: nullish(
    looseObject({
      id: nullish(IdSchema),
      username: nullish(string()),
      email: nullish(string()),
      name: nullish(string()),
      ipAddress: nullish(string()),
    }),
  ),
});

/**
 * A list that Sentry serializes item by item with `serialize()`, which
 * returns `null` for an item whose serializer raises
 * (`src/sentry/api/serializers/base.py`). Drop those instead of failing the
 * whole list.
 */
const serializedList = <T extends GenericSchema>(item: T) =>
  pipe(
    array(nullable(item)),
    transform((items) =>
      items.filter(
        (entry): entry is NonNullable<typeof entry> => entry !== null,
      ),
    ),
  );

/** A legacy user report on an issue, as the API returns it. */
export type UserReport = InferOutput<typeof UserReportSchema>;

/**
 * Get an issue's activity feed, newest first: status and assignee changes,
 * comments, regressions, linked commits, and so on. Sentry returns at most
 * 100 entries, ending with the issue's first-seen entry.
 *
 * @param orgSlug - Organization slug
 * @param issueId - Numeric issue ID
 */
export async function getIssueActivity(
  orgSlug: string,
  issueId: string,
): Promise<IssueActivity[]> {
  const { data } = await apiRequestToRegion(
    await resolveOrgRegion(orgSlug),
    `/organizations/${orgSlug}/issues/${issueId}/activities/`,
    { schema: looseObject({ activity: serializedList(IssueActivitySchema) }) },
  );
  return data.activity;
}

/**
 * List the comments (notes) on an issue, newest first. Unlike the activity
 * feed, this reaches comments past the feed's 100 entries.
 *
 * @param orgSlug - Organization slug
 * @param issueId - Numeric issue ID
 * @param limit - Comments to return (at most 100)
 */
export async function listIssueComments(
  orgSlug: string,
  issueId: string,
  limit: number,
): Promise<IssueActivity[]> {
  const { data } = await apiRequestToRegion(
    await resolveOrgRegion(orgSlug),
    `/organizations/${orgSlug}/issues/${issueId}/notes/`,
    {
      params: { per_page: limit },
      schema: serializedList(IssueActivitySchema),
    },
  );
  return data;
}

/**
 * List one page of the legacy user reports on an issue, newest first.
 *
 * @param orgSlug - Organization slug
 * @param issueId - Numeric issue ID
 * @param options.limit - Reports per page (at most 100)
 * @param options.cursor - Cursor of the page to fetch
 */
export async function listIssueUserReports(
  orgSlug: string,
  issueId: string,
  options: { limit: number; cursor?: string | undefined },
): Promise<PaginatedResponse<UserReport[]>> {
  const { data, headers } = await apiRequestToRegion(
    await resolveOrgRegion(orgSlug),
    `/organizations/${orgSlug}/issues/${issueId}/user-reports/`,
    {
      params: { per_page: options.limit, cursor: options.cursor },
      schema: serializedList(UserReportSchema),
    },
  );
  const { nextCursor } = parseLinkHeader(headers.get("link") ?? null);
  return paginatedResponse(data, nextCursor);
}
