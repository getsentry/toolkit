/**
 * sentry build download <build-id>
 *
 * Download a mobile build artifact (APK/IPA) previously uploaded to Sentry's
 * preprod system for size analysis. Resolves the build's download URL via the
 * preprod-artifacts install-details endpoint and streams the binary to disk.
 *
 * Org-scoped (no project). Sentry SaaS only.
 */

import { resolve } from "node:path";
import type { SentryContext } from "../../context.js";
import { BuildDownloadOutputSchema } from "../../generated/output-schemas/build.js";
import type { BuildDownloadOutputSchema as BuildDownloadOutputSchemaSource } from "../../output-schemas/build.js";
import type { InferOutput } from "valibot";
import {
  buildFormatFromUrl,
  downloadBuildArtifact,
  getBuildInstallDetails,
  toBinaryDownloadUrl,
} from "../../lib/api/preprod-artifacts.js";
import { buildCommand } from "../../lib/command.js";
import { parseFilePath, parseText } from "../../lib/completion-target.js";
import {
  downloadToStdout,
  OVERWRITE_ALIASES,
  OVERWRITE_FLAG,
  STDOUT_OUTPUT,
  writeDownloadFile,
} from "../../lib/download-output.js";
import { ContextError, ResolutionError } from "../../lib/errors.js";
import { mdKvTable, renderMarkdown } from "../../lib/formatters/markdown.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { resolveOrgRegion } from "../../lib/region.js";
import { resolveOrg } from "../../lib/resolve-target.js";
import { sentry } from "../../lib/app-identity.js";

const usageHint = () => sentry`build download <build-id>`;

/** Structured result for `build download`. */
type BuildDownloadResult = InferOutput<typeof BuildDownloadOutputSchemaSource>;

/** Human-readable formatter for the download result. */
function formatDownloadResult(data: BuildDownloadResult): string {
  return renderMarkdown(
    mdKvTable([
      ["Build ID", data.buildId],
      ["Format", data.format],
      ["Saved to", data.output],
    ]),
  );
}

export const downloadCommand = buildCommand({
  docs: {
    brief: "Download a build artifact",
    fullDescription:
      "Download a mobile build artifact (APK or IPA) previously uploaded to " +
      "Sentry's preprod system for size analysis. The build is resolved by " +
      "ID within the organization; the artifact is streamed to a local file.\n\n" +
      "The file takes the name Sentry gives the artifact (such as " +
      "com.example.app-Release@1.2.0+42.ipa) in the current directory, or " +
      "preprod_artifact_<build-id>.<ext> when Sentry sends none. --output " +
      "names another path, and --output - writes the bytes to stdout. An " +
      "existing file is replaced only with --force.\n\n" +
      "This feature only works with Sentry SaaS.",
    examples: [
      {
        description: "Download a build artifact by ID",
        run: "build download 1234567890",
      },
      {
        description: "Download to a specific path",
        run: "build download 1234567890 --output ./app.ipa",
      },
      {
        description: "Write the artifact to stdout",
        run: "build download 1234567890 --output - > app.ipa",
      },
      {
        description: "Output the result as JSON",
        run: "build download 1234567890 --json",
      },
    ],
  },
  output: {
    human: formatDownloadResult,
    schema: BuildDownloadOutputSchema,
  },
  parameters: {
    positional: {
      kind: "tuple",
      parameters: [
        {
          brief: "ID of the build to download",
          parse: parseText,
          placeholder: "build-id",
        },
      ],
    },
    flags: {
      output: {
        kind: "parsed",
        parse: parseFilePath,
        brief:
          "Output path, or - for stdout (default: the artifact's name in the current directory)",
        optional: true,
      },
      force: OVERWRITE_FLAG,
    },
    aliases: { ...OVERWRITE_ALIASES, o: "output" },
  },
  async *func(
    this: SentryContext,
    flags: { output?: string; force: boolean },
    buildId: string,
  ) {
    const resolved = await resolveOrg({ cwd: this.cwd });
    if (!resolved) {
      throw new ContextError("Organization", usageHint());
    }
    const { org } = resolved;

    const details = await getBuildInstallDetails(org, buildId);
    if (!(details.isInstallable && details.installUrl)) {
      throw new ResolutionError(
        `Build ${buildId}`,
        "is not installable",
        usageHint(),
        [
          "The build may still be processing, or it has no downloadable artifact.",
        ],
      );
    }

    const url = toBinaryDownloadUrl(details.installUrl);
    const format = buildFormatFromUrl(url);
    const regionUrl = await resolveOrgRegion(org);
    const artifact = await downloadBuildArtifact(regionUrl, url);
    if (flags.output === STDOUT_OUTPUT) {
      yield* downloadToStdout(artifact.body);
      return;
    }
    const output = resolve(
      this.cwd,
      flags.output ??
        artifact.fileName ??
        `preprod_artifact_${buildId}.${format}`,
    );
    await writeDownloadFile(output, artifact.body, flags.force);

    yield new CommandOutput({
      buildId,
      org,
      output,
      format,
    });
    return { hint: `Downloaded build ${buildId} to ${output}` };
  },
});
