/**
 * Issue note (comment) API functions.
 *
 * Notes are the comments in an issue's activity feed. Sentry serves them from
 * a private group endpoint that `@sentry/api` has no operation for, so these
 * requests go out by hand (see `MANUAL_API_REQUEST_EXCEPTIONS`).
 */

import {
  type InferOutput,
  looseObject,
  nullish,
  number,
  string,
  union,
} from "valibot";

import { ApiError } from "../errors.js";
import { resolveOrgRegion } from "../region.js";
import { apiRequestToRegion } from "./infrastructure.js";

/** The author of a note, as Sentry serializes the user on an activity. */
const NoteUserSchema = looseObject({
  id: union([string(), number()]),
  name: nullish(string()),
  username: nullish(string()),
  email: nullish(string()),
});

/** A note as the notes endpoint returns it: a serialized `note` activity. */
const IssueNoteSchema = looseObject({
  id: union([string(), number()]),
  /** The reference the notes endpoints take; can differ from `id` */
  commentId: nullish(union([string(), number()])),
  type: nullish(string()),
  dateCreated: nullish(string()),
  data: nullish(looseObject({ text: nullish(string()) })),
  user: nullish(NoteUserSchema),
});

/** A note on an issue, as the API returns it. */
export type IssueNote = InferOutput<typeof IssueNoteSchema>;

/**
 * Post a note to an issue's activity feed, visible to everyone in the org.
 *
 * Sentry rejects a note the same user already posted on the issue with a 400
 * ("You have already posted that comment."); callers that retry should treat
 * it as posted ({@link isDuplicateNoteError}).
 *
 * @param orgSlug - Organization slug
 * @param issueId - Numeric issue ID
 * @param text - Note text, posted as is
 * @returns The created note
 */
export async function createIssueNote(
  orgSlug: string,
  issueId: string,
  text: string,
): Promise<IssueNote> {
  const { data } = await apiRequestToRegion(
    await resolveOrgRegion(orgSlug),
    `/organizations/${orgSlug}/issues/${issueId}/notes/`,
    { method: "POST", body: { text }, schema: IssueNoteSchema },
  );
  return data;
}

/**
 * Whether an error is Sentry refusing a note the user already posted on the
 * issue, which means the note is there.
 */
export function isDuplicateNoteError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 400 &&
    (error.detail ?? "").toLowerCase().includes("already posted")
  );
}
