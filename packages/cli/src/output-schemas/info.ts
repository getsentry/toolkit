/**
 * Output schemas of the `sentry info` command.
 */

import {
  boolean,
  description,
  picklist,
  pipe,
  nullable,
  object,
  optional,
  string,
} from "valibot";

/** `info`: the configuration in use and whether its credentials work. */
export const InfoOutputSchema = object({
  config: pipe(
    object({
      org: nullable(string()),
      project: nullable(string()),
      url: string(),
    }),
    description("Default org and project (null when unset) and the Sentry URL"),
  ),
  auth: pipe(
    object({
      type: nullable(picklist(["token"])),
      successful: boolean(),
    }),
    description(
      "Auth method (null when not logged in), and whether the server accepted it",
    ),
  ),
  have_dsn: pipe(boolean(), description("Whether SENTRY_DSN is set")),
  user: pipe(
    optional(object({ email: optional(string()), name: optional(string()) })),
    description(
      "The authenticated user, when the server accepted the credentials",
    ),
  ),
});
