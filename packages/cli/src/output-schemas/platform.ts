/**
 * Output schemas of the `sentry platform` commands.
 */

import {
  array,
  description,
  type InferOutput,
  nullable,
  number,
  object,
  picklist,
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

/** One platform an app may run on, in `platform detect`. */
export const PlatformCandidateSchema = object({
  platform: pipe(string(), description("Platform identifier")),
  sdk: PlatformSchema.entries.sdk,
  package: PlatformSchema.entries.package,
  wizard: PlatformSchema.entries.wizard,
  confidence: pipe(
    number(),
    description("Probability that this is the app's platform, 0 to 1"),
  ),
  level: pipe(
    picklist(["high", "medium", "low"]),
    description("Confidence level: high, medium, or low"),
  ),
  evidence: pipe(
    array(string()),
    description("Files and dependencies that point at the platform"),
  ),
});

/** JSON output of `platform detect`. */
export const PlatformDetectSchema = object({
  path: pipe(string(), description("Directory that was searched")),
  apps: pipe(
    array(
      object({
        path: pipe(
          string(),
          description(
            "App directory relative to `path` ('' for `path` itself)",
          ),
        ),
        platforms: pipe(
          array(string()),
          description(
            "Platforms the app runs on, most likely first: the likeliest candidate above its platform's threshold in each family (javascript, node, python, ...), plus runtimes such as Cloudflare Workers or Electron. Empty when the directory looks like a library.",
          ),
        ),
        candidates: pipe(
          array(PlatformCandidateSchema),
          description("Platforms the app may run on, most likely first"),
        ),
        sentrySdks: pipe(
          array(string()),
          description("Sentry SDK packages the app already depends on"),
        ),
      }),
    ),
    description("Apps found, shallowest first"),
  ),
});

/** JSON output of `platform detect`. */
export type PlatformDetectOutput = InferOutput<typeof PlatformDetectSchema>;
