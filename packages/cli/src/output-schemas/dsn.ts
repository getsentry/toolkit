/**
 * Output schemas of the `sentry dsn` commands.
 */

import { vProjectKey } from "@sentry/api/valibot";
import {
  description,
  type InferOutput,
  object,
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
 * JSON output of `dsn edit`: a client key (DSN) as Sentry saved it,
 * without the secret key or the legacy secret DSN.
 */
export const DsnEditOutputSchema = object({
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
export type DsnKeyOutput = InferOutput<typeof DsnEditOutputSchema>;

/**
 * JSON output of `dsn create`: the created key, or with `--dry-run` the
 * target and the name it would get.
 */
export const DsnCreateOutputSchema = object({
  ...partial(DsnEditOutputSchema).entries,
  org: DsnKeyOutputFields.entries.org,
  project: DsnKeyOutputFields.entries.project,
  dryRun: DryRunOutputField,
});
