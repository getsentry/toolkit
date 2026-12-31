/**
 * Output schemas of the `sentry integration` commands.
 */

import {
  boolean,
  description,
  type InferOutput,
  looseObject,
  nullable,
  object,
  optional,
  picklist,
  pipe,
  string,
} from "valibot";
import { orgListItemSchema } from "./org-list.js";
import { DryRunOutputField } from "./output.js";

/** Provider summary embedded in an installed integration. */
export const IntegrationProviderSchema = looseObject({
  key: pipe(string(), description("Provider key (e.g. github, slack)")),
  name: pipe(string(), description("Provider display name")),
});

/**
 * An integration installed on a Sentry organization.
 *
 * Returned by `/organizations/{org}/integrations/`. The list includes
 * integrations that are pending deletion, so `organizationIntegrationStatus`
 * can be `active`, `disabled`, or `pending_deletion`.
 */
export const SentryIntegrationSchema = pipe(
  looseObject({
    id: pipe(string(), description("Integration ID")),
    name: pipe(string(), description("Integration name (e.g. GitHub org)")),
    domainName: pipe(
      nullable(string()),
      description("External domain (e.g. github.com/getsentry)"),
    ),
    provider: pipe(IntegrationProviderSchema, description("Provider")),
    status: pipe(string(), description("Integration status")),
    organizationIntegrationStatus: pipe(
      string(),
      description("Status of the install in this organization"),
    ),
    externalId: optional(
      pipe(string(), description("Provider-side installation ID")),
    ),
  }),
  description("Installed Sentry integration"),
);

/** JSON output of `integration list`: an installed integration and the org it came from. */
export const IntegrationListItemSchema = orgListItemSchema(
  SentryIntegrationSchema,
);

/** `integration delete`. */
export const IntegrationDeleteOutputSchema = object({
  deleted: pipe(
    boolean(),
    description("Whether it was removed; false when cancelled or a dry run"),
  ),
  org: pipe(string(), description("Organization slug")),
  id: pipe(string(), description("Integration ID")),
  name: pipe(string(), description("Integration name")),
  provider: pipe(string(), description("Integration provider")),
  dryRun: DryRunOutputField,
});

/** JSON output of `integration add`: how the install ended. */
export const IntegrationAddOutputSchema = object({
  org: pipe(string(), description("Organization slug")),
  provider: pipe(string(), description("Provider key (github)")),
  account: pipe(
    string(),
    description("Provider account the command asked to connect"),
  ),
  status: pipe(
    picklist([
      "completed",
      "denied",
      "needs_owner_approval",
      "failed",
      "expired",
    ]),
    description("How the install ended; only completed exits with 0"),
  ),
  integrationId: pipe(
    nullable(string()),
    description("Integration ID, when completed"),
  ),
  connectedAccount: pipe(
    nullable(string()),
    description("Provider account that was connected, when completed"),
  ),
  detail: pipe(
    nullable(string()),
    description("Why the install did not complete"),
  ),
});

/** How an `integration add` run ended. */
export type IntegrationAddOutput = InferOutput<
  typeof IntegrationAddOutputSchema
>;
