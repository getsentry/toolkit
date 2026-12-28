import { ApiError, ApiPermissionError } from "../../api-client";
import type { InboxEventType, InboxSubjectType } from "../../api-client/types";
import { UserInputError } from "../../errors";
import type { ServerContext } from "../../types";

/**
 * What an inbox item is about, in the words a user would use, and the Sentry
 * subject type for each. Sentry registers subject types
 * (`src/sentry/inbox/registry.py`), so a new one needs only an entry here.
 */
const INBOX_SUBJECT_TYPES = {
  issue: "issue",
  investigation: "notebook",
} as const satisfies Record<string, InboxSubjectType>;

export type InboxSubjectName = keyof typeof INBOX_SUBJECT_TYPES;

export const INBOX_SUBJECT_NAMES = Object.keys(INBOX_SUBJECT_TYPES) as [
  InboxSubjectName,
  ...InboxSubjectName[],
];

export function subjectTypeForName(name: InboxSubjectName): InboxSubjectType {
  return INBOX_SUBJECT_TYPES[name];
}

/**
 * The user's word for a Sentry subject type. A subject type Sentry added after
 * this list passes through as is.
 */
export function inboxSubjectTypeLabel(subjectType: string): string {
  for (const [name, type] of Object.entries(INBOX_SUBJECT_TYPES)) {
    if (type === subjectType) {
      return name;
    }
  }
  return subjectType;
}

/**
 * Why an item is in the inbox, in the words a user would use, and the Sentry
 * event types each reason covers (`src/sentry/inbox/issue.py`, `notebook.py`).
 */
const INBOX_REASONS = {
  assigned: ["issue.user_assigned", "issue.team_assigned"],
  mentioned: [
    "issue.user_mentioned",
    "issue.team_mentioned",
    "notebook.user_mentioned",
    "notebook.team_mentioned",
  ],
  pr_ready_for_review: [
    "issue.user_pr_ready_for_review",
    "issue.team_pr_ready_for_review",
    // Items recorded before Sentry split this type by recipient.
    "issue.pr_ready_for_review",
  ],
  investigation_completed: ["notebook.completed"],
  added_to_investigation: ["notebook.participant_added"],
} as const satisfies Record<string, readonly InboxEventType[]>;

export type InboxReason = keyof typeof INBOX_REASONS;

export const INBOX_REASON_NAMES = Object.keys(INBOX_REASONS) as [
  InboxReason,
  ...InboxReason[],
];

export function eventTypesForReasons(
  reasons: readonly InboxReason[],
): InboxEventType[] {
  return reasons.flatMap((reason) => INBOX_REASONS[reason]);
}

/**
 * The reason an event type stands for. An event type Sentry added after this
 * list passes through as is.
 */
export function reasonForEventType(eventType: string): string {
  for (const [reason, eventTypes] of Object.entries(INBOX_REASONS)) {
    if ((eventTypes as readonly string[]).includes(eventType)) {
      return reason;
    }
  }
  return eventType;
}

/** Both inbox scopes, so one login covers reading and updating the inbox. */
const INBOX_SCOPES = ["inbox:read", "inbox:write"] as const;

/**
 * Runs an inbox request and says what to do about the 403s Sentry returns
 * for it: a token with no user behind it, or a login without the inbox scope,
 * which the default login leaves out until the inbox launches.
 */
export async function withInboxErrors<T>(
  context: Pick<ServerContext, "loginWithScopesCommand">,
  request: () => Promise<T>,
): Promise<T> {
  try {
    return await request();
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status === 403 &&
      error.code === "user-required"
    ) {
      throw new UserInputError(
        "The Sentry inbox belongs to a person, and this token has no user behind it, such as an org auth token. Sign in with `sentry auth login` or use a personal auth token.",
        { cause: error },
      );
    }
    // Kept as the permission error, so it still reads as a missing scope
    // that retrying can't fix. Asks for both inbox scopes: `--scope` replaces
    // the login's scopes, so asking for one would drop the other.
    if (
      context.loginWithScopesCommand &&
      error instanceof ApiPermissionError &&
      error.isInsufficientScopeError() &&
      error.acceptedScopes.some((scope) => scope.startsWith("inbox:"))
    ) {
      error.message += `\nThe default Sentry login leaves out the inbox scopes until the inbox launches. Log in again with the default scopes plus inbox:read and inbox:write: \`${context.loginWithScopesCommand(INBOX_SCOPES)}\`.`;
    }
    throw error;
  }
}
