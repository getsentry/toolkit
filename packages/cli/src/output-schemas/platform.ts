/**
 * Output schemas of the `sentry platform` commands.
 */

import {
  description,
  type InferOutput,
  nullable,
  object,
  pipe,
  string,
} from "valibot";

/**
 * JSON output of `platform view`, and of each platform of `platform list`: a
 * Sentry platform and the SDK and wizard that set it up.
 */
export const PlatformSchema = object({
  platform: pipe(
    string(),
    description(
      "Platform identifier, as `project create <name>:<platform>` takes it",
    ),
  ),
  sdk: pipe(
    nullable(string()),
    description(
      "Release registry ID of the SDK that sets it up, such as sentry.python",
    ),
  ),
  package: pipe(
    nullable(string()),
    description(
      "The SDK's package, as <registry>:<name>, such as pypi:sentry-sdk",
    ),
  ),
  version: pipe(
    nullable(string()),
    description("Latest version of the package"),
  ),
  repoUrl: pipe(nullable(string()), description("The SDK's repository")),
  docsUrl: pipe(nullable(string()), description("The SDK's docs")),
  wizard: pipe(
    nullable(string()),
    description(
      "Integration of the wizard command that sets it up, such as nextjs",
    ),
  ),
});

/** JSON output of one platform. */
export type PlatformOutput = InferOutput<typeof PlatformSchema>;
