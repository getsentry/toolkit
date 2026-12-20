/**
 * Output schemas of the `sentry dsn` commands.
 */

import { vProjectKey } from "@sentry/api/valibot";
import {
  array,
  description,
  type InferOutput,
  object,
  optional,
  partial,
  pipe,
  string,
} from "valibot";
import { DryRunOutputField } from "./output.js";

const sdkKey = vProjectKey.entries;

/** Fields the CLI adds to a client key: where it is, and its public DSN. */
const DsnKeyOutputFields = object({
  org: pipe(string(), description("Organization slug")),
  project: pipe(string(), description("Project slug")),
  dsn: pipe(string(), description("Public DSN to configure SDKs with")),
});

/**
 * A client key (DSN) as Sentry saved it, without the secret key or the
 * legacy secret DSN: the JSON output of `dsn rename`, `dsn enable`,
 * `dsn disable`, and `dsn loader`.
 */
export const DsnKeyOutputSchema = object({
  id: sdkKey.id,
  name: sdkKey.name,
  isActive: sdkKey.isActive,
  rateLimit: sdkKey.rateLimit,
  browserSdkVersion: sdkKey.browserSdkVersion,
  dynamicSdkLoaderOptions: sdkKey.dynamicSdkLoaderOptions,
  dateCreated: sdkKey.dateCreated,
  ...DsnKeyOutputFields.entries,
});

/** A client key in `dsn` command output. */
export type DsnKeyOutput = InferOutput<typeof DsnKeyOutputSchema>;

/**
 * JSON output of `dsn rate-limit`: the key as Sentry saved it, and the
 * change Sentry did not save, like `cli upgrade`'s `warnings`.
 */
export const DsnRateLimitOutputSchema = object({
  ...DsnKeyOutputSchema.entries,
  warnings: pipe(
    optional(array(string())),
    description(
      "The change Sentry did not save: a rate limit on a plan without DSN rate limits. Omitted when Sentry saved it.",
    ),
  ),
});

/** JSON output of `dsn rate-limit`. */
export type DsnRateLimitOutput = InferOutput<typeof DsnRateLimitOutputSchema>;

/**
 * JSON output of `dsn create`: the created key, or with `--dry-run` the
 * target and the name it would get.
 */
export const DsnCreateOutputSchema = object({
  ...partial(DsnKeyOutputSchema).entries,
  org: DsnKeyOutputFields.entries.org,
  project: DsnKeyOutputFields.entries.project,
  dryRun: DryRunOutputField,
});

/** One public DSN in `dsn list`. */
export const DsnListItemSchema = object({
  name: sdkKey.name,
  isActive: sdkKey.isActive,
  dateCreated: sdkKey.dateCreated,
  ...DsnKeyOutputFields.entries,
});
