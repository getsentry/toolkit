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
 * legacy secret DSN.
 */
const DsnKeySchema = object({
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
export type DsnKeyOutput = InferOutput<typeof DsnKeySchema>;

/**
 * JSON output of `dsn edit`: the key as Sentry saved it, and the changes
 * Sentry did not save, like `cli upgrade`'s `warnings`.
 */
export const DsnEditOutputSchema = object({
  ...DsnKeySchema.entries,
  warnings: pipe(
    optional(array(string())),
    description(
      "Requested changes Sentry did not save, such as a rate limit on a plan without DSN rate limits. Omitted when every change was saved.",
    ),
  ),
});

/** JSON output of `dsn edit`. */
export type DsnEditOutput = InferOutput<typeof DsnEditOutputSchema>;

/**
 * JSON output of `dsn create`: the created key, or with `--dry-run` the
 * target and the name it would get.
 */
export const DsnCreateOutputSchema = object({
  ...partial(DsnKeySchema).entries,
  org: DsnKeyOutputFields.entries.org,
  project: DsnKeyOutputFields.entries.project,
  dryRun: DryRunOutputField,
});
