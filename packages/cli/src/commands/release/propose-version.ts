/**
 * sentry release propose-version
 *
 * Propose a release version by checking CI environment variables,
 * falling back to the current git HEAD SHA.
 *
 * Detection order (matching the original sentry-cli):
 * 1. SENTRY_RELEASE env var
 * 2. SOURCE_VERSION (Heroku)
 * 3. HEROKU_BUILD_COMMIT / HEROKU_SLUG_COMMIT
 * 4. CODEBUILD_RESOLVED_SOURCE_VERSION (AWS CodeBuild)
 * 5. CIRCLE_SHA1 (CircleCI)
 * 6. CF_PAGES_COMMIT_SHA (Cloudflare Pages)
 * 7. GAE_DEPLOYMENT_ID (Google App Engine)
 * 8. GITHUB_SHA (GitHub Actions)
 * 9. VERCEL_GIT_COMMIT_SHA (Vercel)
 * 10. RENDER_GIT_COMMIT (Render)
 * 11. NETLIFY_COMMIT_SHA (Netlify)
 * 12. CI_COMMIT_SHA (GitLab CI)
 * 13. BITBUCKET_COMMIT (Bitbucket Pipelines)
 * 14. TRAVIS_COMMIT (Travis CI)
 * 15. Git HEAD SHA (fallback)
 */

import type { SentryContext } from "../../context.js";
import { ReleaseProposeVersionOutputSchema } from "../../generated/output-schemas/release.js";
import { buildCommand } from "../../lib/command.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import {
  type ProposedVersion,
  proposeReleaseVersion,
} from "../../lib/release-version.js";

function formatProposedVersion(result: ProposedVersion): string {
  return result.version;
}

export const proposeVersionCommand = buildCommand({
  docs: {
    brief: "Propose a release version",
    fullDescription:
      "Propose a release version from CI environment variables or git HEAD SHA.\n\n" +
      "Detection order:\n" +
      "  1. SENTRY_RELEASE env var\n" +
      "  2. SOURCE_VERSION (Heroku)\n" +
      "  3. HEROKU_BUILD_COMMIT / HEROKU_SLUG_COMMIT\n" +
      "  4. CODEBUILD_RESOLVED_SOURCE_VERSION (AWS CodeBuild)\n" +
      "  5. CIRCLE_SHA1 (CircleCI)\n" +
      "  6. CF_PAGES_COMMIT_SHA (Cloudflare Pages)\n" +
      "  7. GAE_DEPLOYMENT_ID (Google App Engine)\n" +
      "  8. GITHUB_SHA (GitHub Actions)\n" +
      "  9. VERCEL_GIT_COMMIT_SHA (Vercel)\n" +
      "  10. RENDER_GIT_COMMIT (Render)\n" +
      "  11. NETLIFY_COMMIT_SHA (Netlify)\n" +
      "  12. CI_COMMIT_SHA (GitLab CI)\n" +
      "  13. BITBUCKET_COMMIT (Bitbucket Pipelines)\n" +
      "  14. TRAVIS_COMMIT (Travis CI)\n" +
      "  15. Git HEAD SHA (fallback)",
    examples: [
      {
        description: "Propose a version from git HEAD",
        run: "release propose-version",
      },
      {
        description: "Output as JSON",
        run: "release propose-version --json",
      },
      {
        description: "Create a release named after the proposed version",
        run: 'release create "$(sentry release propose-version --json | jq -r .version)"',
      },
    ],
  },
  output: {
    human: formatProposedVersion,
    schema: ReleaseProposeVersionOutputSchema,
  },
  parameters: {},
  async *func(
    this: SentryContext,
    _flags: { readonly json: boolean; readonly fields?: string[] },
  ) {
    const proposed = proposeReleaseVersion(this.env, this.cwd);
    yield new CommandOutput(proposed);
    return {
      hint:
        proposed.source === "git"
          ? "Detected from git HEAD"
          : `Detected from ${proposed.source}`,
    };
  },
});
