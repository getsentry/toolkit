/**
 * Release version detection shared by `sentry release propose-version` and
 * the sourcemap upload commands, which need a release for `--dist`.
 *
 * Detection order (matching the original sentry-cli): `SENTRY_RELEASE`, then
 * the commit variables of common CI and hosting providers, then the git HEAD
 * SHA.
 */

import { getHeadCommit } from "./git.js";
import { logger } from "./logger.js";

const log = logger.withTag("release-version");

/**
 * Environment variables checked in priority order.
 * Each entry: [env var name, human-readable source label].
 */
const RELEASE_ENV_VARS: ReadonlyArray<readonly [string, string]> = [
  ["SENTRY_RELEASE", "SENTRY_RELEASE"],
  ["SOURCE_VERSION", "SOURCE_VERSION (Heroku)"],
  ["HEROKU_BUILD_COMMIT", "HEROKU_BUILD_COMMIT"],
  ["HEROKU_SLUG_COMMIT", "HEROKU_SLUG_COMMIT"],
  [
    "CODEBUILD_RESOLVED_SOURCE_VERSION",
    "CODEBUILD_RESOLVED_SOURCE_VERSION (AWS)",
  ],
  ["CIRCLE_SHA1", "CIRCLE_SHA1 (CircleCI)"],
  ["CF_PAGES_COMMIT_SHA", "CF_PAGES_COMMIT_SHA (Cloudflare)"],
  ["GAE_DEPLOYMENT_ID", "GAE_DEPLOYMENT_ID (Google App Engine)"],
  ["GITHUB_SHA", "GITHUB_SHA (GitHub Actions)"],
  ["VERCEL_GIT_COMMIT_SHA", "VERCEL_GIT_COMMIT_SHA (Vercel)"],
  ["RENDER_GIT_COMMIT", "RENDER_GIT_COMMIT (Render)"],
  ["NETLIFY_COMMIT_SHA", "NETLIFY_COMMIT_SHA (Netlify)"],
  ["CI_COMMIT_SHA", "CI_COMMIT_SHA (GitLab CI)"],
  ["BITBUCKET_COMMIT", "BITBUCKET_COMMIT (Bitbucket Pipelines)"],
  ["TRAVIS_COMMIT", "TRAVIS_COMMIT (Travis CI)"],
];

/** A detected release version and where it came from. */
export type ProposedVersion = {
  /** The release version. */
  version: string;
  /** The env var label it came from, or `"git"` for the HEAD SHA. */
  source: string;
};

/**
 * Propose a release version from the environment, falling back to the git
 * HEAD SHA of `cwd`.
 *
 * @throws {ValidationError} When no variable is set and `cwd` is not in a git
 *   working tree.
 */
export function proposeReleaseVersion(
  env: NodeJS.ProcessEnv,
  cwd: string,
): ProposedVersion {
  for (const [envVar, source] of RELEASE_ENV_VARS) {
    const value = env[envVar]?.trim();
    if (value) {
      return { version: value, source };
    }
  }
  return { version: getHeadCommit(cwd), source: "git" };
}

/**
 * The release to upload a distribution under. Sentry keeps a distribution
 * only under a release, so `--dist` without `--release` uses
 * {@link proposeReleaseVersion}. Returns `release` unchanged otherwise.
 */
export function releaseForDist(
  release: string | undefined,
  hasDist: boolean,
  env: NodeJS.ProcessEnv,
  cwd: string,
): string | undefined {
  if (release || !hasDist) {
    return release;
  }
  const proposed = proposeReleaseVersion(env, cwd);
  log.info(
    `No --release given; uploading --dist under release ${proposed.version} (from ${proposed.source}).`,
  );
  return proposed.version;
}
