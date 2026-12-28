/**
 * Output schemas of the `sentry member` commands.
 */

import { vListOrgMembersResponse } from "@sentry/api/valibot";
import {
  array,
  description,
  looseObject,
  optional,
  partial,
  pick,
  pipe,
  string,
} from "valibot";
import { orgListItemSchema } from "./org-list.js";

const sdkMember = vListOrgMembersResponse.item;

/**
 * A member of an organization, or an invite to it.
 *
 * Picks the fields the CLI shows from the generated schema. ID, email,
 * name, and role are always set; the rest are optional.
 */
export const SentryMemberSchema = looseObject({
  ...partial(
    pick(sdkMember, ["pending", "expired", "inviteStatus", "dateCreated"]),
  ).entries,
  ...pick(sdkMember, ["id", "email", "name", "orgRole"]).entries,
  teams: optional(
    pipe(
      array(string()),
      description(
        "Slugs of the member's teams; fetched only with --teams or --fields teams",
      ),
    ),
  ),
});

/** JSON output of `member list`: a member and the org it came from. */
export const MemberListItemSchema = orgListItemSchema(SentryMemberSchema);
