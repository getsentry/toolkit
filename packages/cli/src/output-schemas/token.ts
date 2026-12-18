/**
 * Output schemas of the `sentry token` commands.
 */

import { boolean, description, object, optional, pipe, string } from "valibot";
import { OrgAuthTokenSchema } from "../types/sentry.js";
import { DryRunOutputField } from "./output.js";

// Also validates the org auth token API responses at runtime, so it stays in
// `types/sentry.ts`.
export { OrgAuthTokenSchema } from "../types/sentry.js";

const token = OrgAuthTokenSchema.pipe[0].entries;
const org = pipe(string(), description("Organization slug"));

/** `token create`: the new token, or its name with `--dry-run`. */
export const TokenCreateOutputSchema = object({
  org,
  name: token.name,
  dryRun: DryRunOutputField,
  id: optional(token.id),
  scopes: optional(token.scopes),
  token: pipe(
    token.token,
    description("Full token value, shown only now; absent with --dry-run"),
  ),
  tokenLastCharacters: optional(token.tokenLastCharacters),
  dateCreated: optional(token.dateCreated),
  dateLastUsed: optional(token.dateLastUsed),
  projectLastUsedId: token.projectLastUsedId,
});

/** `token delete`. */
export const TokenDeleteOutputSchema = object({
  deleted: pipe(
    boolean(),
    description(
      "Whether the token was deleted; false when cancelled or a dry run",
    ),
  ),
  org,
  id: pipe(string(), description("Token ID")),
  name: pipe(string(), description("Token name")),
  dryRun: DryRunOutputField,
});
