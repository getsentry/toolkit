/**
 * sentry sourcemap react-native gradle
 *
 * Upload a React Native bundle + sourcemap during a Gradle build step (invoked
 * by the sentry-android-gradle-plugin). Injects a debug ID into the bundle and
 * its sourcemap, then uploads both as artifacts under the `~/<filename>`
 * convention — with debug-ID-only matching, or per release/distribution.
 * A Hermes bytecode bundle is never modified: it uploads with the debug ID the
 * Sentry Metro plugin gave it, or without one, as with `react-native xcode`.
 *
 * Mirrors the legacy `sentry-cli react-native gradle`.
 */

import { readFile, stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import type { SentryContext } from "../../../context.js";
import { SourcemapReactNativeGradleOutputSchema } from "../../../generated/output-schemas/sourcemap.js";
import type { SourcemapReactNativeGradleOutputSchema as SourcemapReactNativeGradleOutputSchemaSource } from "../../../output-schemas/sourcemap.js";
import type { InferOutput } from "valibot";
import type { ArtifactFile } from "../../../lib/api/sourcemaps.js";
import { uploadSourcemaps } from "../../../lib/api/sourcemaps.js";
import { buildCommand } from "../../../lib/command.js";
import {
  parseFilePath,
  parseRelease,
  parseText,
} from "../../../lib/completion-target.js";
import { ContextError, ValidationError } from "../../../lib/errors.js";
import { mdKvTable, renderMarkdown } from "../../../lib/formatters/markdown.js";
import { CommandOutput } from "../../../lib/formatters/output.js";
import { logger } from "../../../lib/logger.js";
import { releaseForDist } from "../../../lib/release-version.js";
import { resolveOrgAndProject } from "../../../lib/resolve-target.js";
import { saveRepositoryLink } from "../../../lib/repository-link.js";
import {
  NO_WAIT_FLAG,
  resolveUploadWait,
  WAIT_FLAG,
} from "../../../lib/upload-flags.js";
import { injectDebugId } from "../../../lib/sourcemap/debug-id.js";
import { missingDebugIdWarning } from "../../../lib/sourcemap/hermes.js";
import { stripProjectRoot } from "../../../lib/sourcemap/strip-sources.js";
import { sentry } from "../../../lib/app-identity.js";

const log = logger.withTag("react-native.gradle");

const usageHint = () =>
  sentry`sourcemap react-native gradle --sourcemap <path> --bundle <path>`;

/** Little-endian magic (0xFB0BD1E5) that starts an indexed RAM bundle. */
const RAM_BUNDLE_MAGIC = [0xe5, 0xd1, 0x0b, 0xfb];

/** Flags accepted by `react-native gradle`. */
type GradleFlags = {
  sourcemap: string;
  bundle: string;
  release?: string;
  dist?: string[];
  wait?: number | string;
  "no-wait"?: boolean;
};

/** Structured result for the gradle upload. */
type GradleResult = InferOutput<
  typeof SourcemapReactNativeGradleOutputSchemaSource
>;

/** Human-readable summary. */
function formatGradleResult(data: GradleResult): string {
  const rows: [string, string][] = [
    ["Bundle", data.bundle],
    ["Sourcemap", data.sourcemap],
  ];
  if (data.debugId) {
    rows.push(["Debug ID", data.debugId]);
  }
  if (data.release) {
    rows.push(["Release", data.release]);
  }
  if (data.dist && data.dist.length > 0) {
    rows.push(["Distributions", data.dist.join(", ")]);
  }
  return renderMarkdown(mdKvTable(rows));
}

/** Ensure a path exists and is a regular file. */
async function assertFile(path: string, label: string): Promise<void> {
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) {
    throw new ValidationError(`${label} not found: ${path}`, label);
  }
}

/** Reject indexed RAM bundles, which cannot carry an injected debug ID. */
async function assertNotRamBundle(bundlePath: string): Promise<void> {
  const handle = await readFile(bundlePath);
  const isRamBundle =
    handle.length >= RAM_BUNDLE_MAGIC.length &&
    RAM_BUNDLE_MAGIC.every((byte, i) => handle[i] === byte);
  if (isRamBundle) {
    throw new ValidationError(
      "Indexed RAM bundles are not supported. Use a plain or Hermes bundle.",
      "bundle",
    );
  }
}

/**
 * Build the artifact list for a bundle + sourcemap pair, with the debug ID
 * when there is one.
 */
function buildArtifacts(
  bundlePath: string,
  sourcemapPath: string,
  debugId: string | undefined,
): ArtifactFile[] {
  const bundleName = basename(bundlePath);
  const sourcemapName = basename(sourcemapPath);
  const debugIdField = debugId ? { debugId } : {};
  return [
    {
      path: bundlePath,
      ...debugIdField,
      type: "minified_source",
      url: `~/${bundleName}`,
      sourcemapFilename: sourcemapName,
    },
    {
      path: sourcemapPath,
      ...debugIdField,
      type: "source_map",
      url: `~/${sourcemapName}`,
    },
  ];
}

export const gradleCommand = buildCommand({
  docs: {
    brief: "Upload a React Native bundle + sourcemap (Gradle build step)",
    fullDescription:
      "Upload a React Native bundle and sourcemap during a Gradle build step " +
      "(invoked by the sentry-android-gradle-plugin). A debug ID is injected " +
      "into both files and they are uploaded under the `~/<filename>` " +
      "convention.\n\n" +
      "A Hermes bytecode bundle is never modified. It uploads with the debug " +
      "ID the Sentry React Native Metro plugin added, or without one, so " +
      "events match it by release and distribution. Without `--release`, " +
      "nothing can match it.\n\n" +
      "Without `--release`, files are matched by debug ID. With `--release`, " +
      "they are also uploaded for each `--dist`. `--dist` without " +
      "`--release` uses the release `sentry release propose-version` " +
      "detects.\n\n" +
      "In CI, the command waits up to five minutes for Sentry to finish " +
      "processing the upload and exits with an error if processing fails. " +
      "Elsewhere it exits once Sentry accepts the upload. Pass `--wait` or " +
      "`--no-wait` to override, and `--wait=<seconds>` to change the limit " +
      "(`--wait=0` waits with no limit).\n\n" +
      "Indexed/file RAM bundles (a pre-Hermes format) are not " +
      "supported; use a plain or Hermes bundle.",
    examples: [
      {
        description:
          "Upload a bundle and sourcemap by debug ID (called by the Gradle plugin)",
        run: "sourcemap react-native gradle --bundle index.android.bundle --sourcemap index.android.bundle.map",
      },
      {
        description: "Also associate with a release and distribution",
        run: "sourcemap react-native gradle --bundle index.android.bundle --sourcemap index.android.bundle.map --release com.example.app@1.0.0 --dist 1000",
      },
    ],
  },
  output: {
    human: formatGradleResult,
    schema: SourcemapReactNativeGradleOutputSchema,
  },
  parameters: {
    flags: {
      sourcemap: {
        kind: "parsed",
        parse: parseFilePath,
        brief: "Path to the sourcemap to upload",
      },
      bundle: {
        kind: "parsed",
        parse: parseFilePath,
        brief: "Path to the bundle to upload",
      },
      release: {
        kind: "parsed",
        parse: parseRelease,
        brief: "Release version to publish to",
        optional: true,
      },
      dist: {
        kind: "parsed",
        parse: parseText,
        variadic: true,
        brief: "Distribution(s) to publish (repeatable)",
        optional: true,
      },
      wait: WAIT_FLAG,
      "no-wait": NO_WAIT_FLAG,
    },
  },
  async *func(this: SentryContext, flags: GradleFlags) {
    const bundlePath = resolve(this.cwd, flags.bundle);
    const sourcemapPath = resolve(this.cwd, flags.sourcemap);
    await assertFile(bundlePath, "bundle");
    await assertFile(sourcemapPath, "sourcemap");
    await assertNotRamBundle(bundlePath);
    const dists = flags.dist ?? [];
    const release = releaseForDist(
      flags.release,
      dists.length > 0,
      this.env,
      this.cwd,
    );

    const resolved = await resolveOrgAndProject({
      cwd: this.cwd,
      usageHint: usageHint(),
    });
    if (!resolved) {
      throw new ContextError("Organization and project", usageHint());
    }
    // Not awaited: linking runs alongside the upload and never rejects.
    void saveRepositoryLink(this.cwd, resolved);
    const { org, project } = resolved;

    log.info("Processing React Native sourcemaps for Sentry upload.");
    const injected = await injectDebugId(bundlePath, sourcemapPath);
    const debugId = injected.debugId || undefined;
    if (injected.skipReason === "hermes_bytecode") {
      log.warn(missingDebugIdWarning({ bundle: bundlePath, release }));
    }
    const files = buildArtifacts(bundlePath, sourcemapPath, debugId);
    // Gradle runs this from the project root (as sentry-cli assumed).
    await stripProjectRoot(files, this.cwd);

    const { wait, maxWaitMs } = resolveUploadWait(flags, this.env);
    let uploads = 0;
    if (release && dists.length > 0) {
      for (const dist of dists) {
        log.info(
          `Uploading sourcemaps for release ${release} distribution ${dist}`,
        );
        // oxlint-disable-next-line no-await-in-loop -- each upload already sends its chunks in parallel; one dist at a time keeps that cap
        await uploadSourcemaps({
          org,
          project,
          release,
          dist,
          files,
          wait,
          maxWaitMs,
        });
        uploads += 1;
      }
    } else {
      await uploadSourcemaps({
        org,
        project,
        release,
        files,
        wait,
        maxWaitMs,
      });
      uploads = 1;
    }

    yield new CommandOutput({
      bundle: bundlePath,
      sourcemap: sourcemapPath,
      debugId,
      release,
      dist: dists.length > 0 ? dists : undefined,
      uploads,
    });
    return {
      hint: debugId
        ? `Uploaded ${uploads} artifact set(s) with debug ID ${debugId}.`
        : `Uploaded ${uploads} artifact set(s) without a debug ID.`,
    };
  },
});
