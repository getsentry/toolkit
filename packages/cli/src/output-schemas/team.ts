/**
 * Output schemas of the `sentry team` commands.
 */

import { vBaseTeam } from "@sentry/api/valibot";
import {
  array,
  description,
  type InferOutput,
  looseObject,
  object,
  optional,
  partial,
  pick,
  pipe,
  string,
} from "valibot";
import { orgListItemSchema } from "./org-list.js";
import { DryRunOutputField } from "./output.js";

/**
 * A team in a Sentry organization.
 *
 * Derived from the auto-generated `vBaseTeam` schema, picking only the
 * fields used in CLI output. All picked fields are widened to optional via
 * `.partial()`, then core identifiers (id, slug, name) are re-required.
 */
export const SentryTeamSchema = looseObject({
  ...partial(
    pick(vBaseTeam, [
      "id",
      "slug",
      "name",
      "dateCreated",
      "isMember",
      "teamRole",
      "memberCount",
    ]),
  ).entries,
  id: pipe(string(), description("Team ID")),
  slug: pipe(string(), description("Team slug")),
  name: pipe(string(), description("Team name")),
});

/** JSON output of `team list`: a team and the org it came from. */
export const TeamListItemSchema = orgListItemSchema(SentryTeamSchema);

/** The fields `team create` adds to the created team. */
export const TeamCreateOutputFields = object({
  orgSlug: pipe(string(), description("Organization slug")),
  dryRun: DryRunOutputField,
});

/**
 * JSON output of `team create`: the created team, or with `--dry-run` the
 * slug and name it would get (no `id`).
 */
export const TeamCreateOutputSchema = looseObject({
  ...SentryTeamSchema.entries,
  id: optional(pipe(string(), description("Team ID (absent with --dry-run)"))),
  ...TeamCreateOutputFields.entries,
});

/** JSON output of `team create`. */
export type TeamCreateOutput = InferOutput<typeof TeamCreateOutputSchema>;

/**
 * JSON output of `team link` and `team unlink`: the team that changed and
 * the teams with access to the project afterwards.
 */
export const TeamLinkOutputSchema = object({
  org: pipe(string(), description("Organization slug")),
  project: pipe(string(), description("Project slug")),
  team: pipe(string(), description("Slug of the team linked or unlinked")),
  dryRun: DryRunOutputField,
  teams: pipe(
    array(pick(SentryTeamSchema, ["id", "slug", "name"])),
    description(
      "Teams with access to the project (current ones with --dry-run)",
    ),
  ),
});

/** JSON output of `team link` and `team unlink`. */
export type TeamLinkOutput = InferOutput<typeof TeamLinkOutputSchema>;
