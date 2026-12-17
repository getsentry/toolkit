/**
 * Event context API functions
 *
 * Suspect commits and source links for one event, which `issue view` shows
 * next to the event.
 */

import {
  type GetProjectStacktraceLinkData,
  type GetProjectStacktraceLinkResponse,
  getProjectStacktraceLink,
  listProjectEventCommitters,
} from "@sentry/api";
import {
  array,
  type InferOutput,
  looseObject,
  nullish,
  number,
  string,
  union,
} from "valibot";

import { omitUndefined } from "../omit-undefined.js";
import {
  getOrgSdkConfig,
  unwrapResult,
  unwrapValidatedResult,
} from "./infrastructure.js";

const EventCommittersSchema = looseObject({
  committers: array(
    looseObject({
      author: nullish(
        looseObject({ name: nullish(string()), email: nullish(string()) }),
      ),
      commits: array(
        looseObject({
          id: union([string(), number()]),
          message: nullish(string()),
          suspectCommitType: nullish(string()),
        }),
      ),
    }),
  ),
});

/** Suspect commits for an event, grouped by author. */
export type EventCommitters = InferOutput<
  typeof EventCommittersSchema
>["committers"];

/**
 * Get the suspect commits for an event.
 *
 * Sentry returns 404 when the event has none.
 *
 * @param orgSlug - Organization slug
 * @param project - Project slug or numeric ID
 * @param eventId - Event ID
 * @param signal - Aborts the request, including its retries
 */
export async function getEventCommitters(
  orgSlug: string,
  project: string,
  eventId: string,
  signal?: AbortSignal,
): Promise<EventCommitters> {
  const result = await listProjectEventCommitters({
    ...getOrgSdkConfig(),
    path: {
      organization_id_or_slug: orgSlug,
      project_id_or_slug: project,
      event_id: eventId,
    },
    ...(signal && { signal }),
  });
  const data = unwrapValidatedResult(
    result,
    "Failed to get suspect commits",
    EventCommittersSchema,
    `/projects/${orgSlug}/${project}/events/${eventId}/committers/`,
  );
  return data.committers;
}

type LinkQuery = GetProjectStacktraceLinkData["query"];

/** Query of the stack trace link lookup: one frame and its event. */
export type StacktraceLinkQuery = Pick<LinkQuery, "file"> & {
  [K in Exclude<keyof LinkQuery, "file">]?: LinkQuery[K] | undefined;
};

/**
 * Map a stack frame to a file in a linked repository through the project's
 * code mappings.
 *
 * @param orgSlug - Organization slug
 * @param project - Project slug or numeric ID
 * @param query - Frame and event details
 * @param signal - Aborts the request, including its retries
 */
export async function getStacktraceLink(
  orgSlug: string,
  project: string,
  query: StacktraceLinkQuery,
  signal?: AbortSignal,
): Promise<GetProjectStacktraceLinkResponse> {
  const result = await getProjectStacktraceLink({
    ...getOrgSdkConfig(),
    path: { organization_id_or_slug: orgSlug, project_id_or_slug: project },
    query: { ...omitUndefined(query), file: query.file },
    ...(signal && { signal }),
  });
  return unwrapResult<GetProjectStacktraceLinkResponse>(
    result,
    "Failed to get stack trace link",
  );
}
