/**
 * sentry snapshots download
 *
 * Download baseline snapshot images from Sentry's preprod system to a local
 * directory. Resolve a snapshot by its numeric ID, or the latest baseline for
 * an app by its app ID (optionally filtered by `--branch`). Ensures the
 * downloadable archive is built (triggering + polling if needed), then extracts
 * the images.
 *
 * Org-scoped. Sentry SaaS only.
 */

import { resolve } from "node:path";
import type { SentryContext } from "../../context.js";
import { SnapshotsDownloadOutputSchema } from "../../generated/output-schemas/snapshots.js";
import type { SnapshotsDownloadOutputSchema as SnapshotsDownloadOutputSchemaSource } from "../../output-schemas/snapshots.js";
import type { InferOutput } from "valibot";
import {
  getLatestBaseSnapshot,
  openSnapshotArchive,
  waitForSnapshotArchive,
} from "../../lib/api/preprod-artifacts.js";
import { buildCommand } from "../../lib/command.js";
import {
  parseDirectoryPath,
  parseText,
  parseVcsRef,
} from "../../lib/completion-target.js";
import { getDefaultProject } from "../../lib/db/defaults.js";
import {
  ApiError,
  ContextError,
  ResolutionError,
  ValidationError,
} from "../../lib/errors.js";
import { mdKvTable, renderMarkdown } from "../../lib/formatters/markdown.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { logger } from "../../lib/logger.js";
import { resolveOrg } from "../../lib/resolve-target.js";
import { extractZipStream } from "../../lib/snapshots/archive.js";
import { isAllDigits } from "../../lib/utils.js";
import { sentry } from "../../lib/app-identity.js";

const log = logger.withTag("snapshots.download");

const usageHint = () => sentry`snapshots download <snapshot-id|app-id>`;
const DEFAULT_OUTPUT = "./snapshots-base/";

/** Flags accepted by `snapshots download`. */
type DownloadFlags = {
  "app-id"?: string;
  "snapshot-id"?: string;
  branch?: string;
  output?: string;
};

/** Structured result for `snapshots download`. */
type SnapshotDownloadResult = InferOutput<
  typeof SnapshotsDownloadOutputSchemaSource
>;

/** Human-readable formatter for the download result. */
function formatDownloadResult(data: SnapshotDownloadResult): string {
  return renderMarkdown(
    mdKvTable([
      ["Snapshot ID", data.snapshotId],
      ["Images", String(data.imageCount)],
      ["Saved to", data.output],
    ]),
  );
}

/** What to download: one snapshot, or an app's latest baseline. */
type SnapshotTarget = { snapshotId: string } | { appId: string };

/**
 * Read the `<snapshot-id|app-id>` positional before any I/O. Snapshot IDs
 * are numeric artifact IDs, so anything else is an app ID. The hidden
 * `--snapshot-id` and `--app-id` flags still name each one directly.
 * `--branch` picks among an app's baselines, so it conflicts with a snapshot
 * ID, which names one snapshot.
 *
 * @throws {ValidationError} On conflicting arguments.
 * @throws {ContextError} When nothing names a snapshot or app.
 */
function resolveSnapshotTarget(
  flags: DownloadFlags,
  id: string | undefined,
): SnapshotTarget {
  const given = [id, flags["app-id"], flags["snapshot-id"]].filter(Boolean);
  if (given.length > 1) {
    throw new ValidationError(
      "Name one snapshot ID or app ID, not several",
      "app-id",
    );
  }
  const numeric = id !== undefined && isAllDigits(id);
  const snapshotId = flags["snapshot-id"] ?? (numeric ? id : undefined);
  const appId = flags["app-id"] ?? (numeric ? undefined : id);
  if (snapshotId) {
    if (flags.branch) {
      throw new ValidationError(
        "--branch cannot be used with a snapshot ID, which names one snapshot",
        "branch",
      );
    }
    return { snapshotId };
  }
  if (appId) {
    return { appId };
  }
  throw new ContextError("Snapshot or app ID", usageHint(), []);
}

/**
 * Resolve the optional project (for `--app-id` with org auth tokens) from
 * `SENTRY_PROJECT` (honoring `<org>/<project>` combo notation) then the
 * configured default project.
 */
function resolveOptionalProject(env: NodeJS.ProcessEnv): string | undefined {
  const raw = env["SENTRY_PROJECT"]?.trim();
  if (raw) {
    const parts = raw.split("/");
    return parts.length === 2 ? parts[1] : raw;
  }
  return getDefaultProject() ?? undefined;
}

/** Resolve the snapshot ID to download. */
async function resolveSnapshotId(
  org: string,
  target: SnapshotTarget,
  branch: string | undefined,
  project: string | undefined,
): Promise<string> {
  if ("snapshotId" in target) {
    return target.snapshotId;
  }

  const { appId } = target;
  log.info(`Resolving latest baseline snapshot for app '${appId}'...`);
  const latest = await getLatestBaseSnapshot(org, appId, {
    branch,
    project,
  });
  if (!latest) {
    const branchMsg = branch ? ` on branch '${branch}'` : "";
    throw new ResolutionError(
      `Baseline snapshot for app '${appId}'${branchMsg}`,
      "not found",
      usageHint(),
      ["No baseline snapshot exists for this app yet."],
    );
  }
  log.info(
    `Found snapshot ${latest.headArtifactId} (${latest.imageCount} images)`,
  );
  return latest.headArtifactId;
}

export const downloadCommand = buildCommand({
  docs: {
    brief: "Download baseline snapshot images",
    fullDescription:
      "Download baseline snapshot images from Sentry's preprod system to a " +
      "local directory.\n\n" +
      "Pass a numeric snapshot ID to download that snapshot, or an app ID to " +
      "resolve its latest baseline (org auth tokens need a project for an " +
      "app ID, from SENTRY_PROJECT or the default project).\n\n" +
      "This feature only works with Sentry SaaS.",
    examples: [
      {
        description: "Download a specific baseline snapshot by ID",
        run: "snapshots download 1234567890",
      },
      {
        description:
          "Download the latest baseline for an app, filtered by branch",
        run: "snapshots download my-app --branch main",
      },
      {
        description: "Extract images to a specific directory",
        run: "snapshots download my-app --output ./baseline/",
      },
    ],
  },
  output: {
    human: formatDownloadResult,
    schema: SnapshotsDownloadOutputSchema,
  },
  parameters: {
    positional: {
      kind: "tuple",
      parameters: [
        {
          placeholder: "snapshot-id|app-id",
          brief:
            "Snapshot ID, or an app ID (e.g. my-app) to take its latest baseline",
          parse: parseText,
          optional: true,
        },
      ],
    },
    flags: {
      // Kept for scripts that predate the positional.
      "app-id": {
        kind: "parsed",
        parse: parseText,
        brief: "App ID whose latest baseline to download",
        optional: true,
        hidden: true as const,
      },
      "snapshot-id": {
        kind: "parsed",
        parse: parseText,
        brief: "Snapshot ID to download",
        optional: true,
        hidden: true as const,
      },
      branch: {
        kind: "parsed",
        parse: parseVcsRef,
        brief:
          "Git branch to take the app's latest baseline from (cannot be used with a snapshot ID)",
        optional: true,
      },
      output: {
        kind: "parsed",
        parse: parseDirectoryPath,
        brief: `Directory for extracted images (default: ${DEFAULT_OUTPUT})`,
        optional: true,
      },
    },
    aliases: {
      o: "output",
    },
  },
  async *func(this: SentryContext, flags: DownloadFlags, id?: string) {
    // Validate the arguments before any I/O so bad usage fails fast.
    const target = resolveSnapshotTarget(flags, id);

    const resolved = await resolveOrg({ cwd: this.cwd });
    if (!resolved) {
      throw new ContextError("Organization", usageHint());
    }
    const { org } = resolved;
    const project = resolveOptionalProject(this.env);

    const snapshotId = await resolveSnapshotId(
      org,
      target,
      flags.branch,
      project,
    );

    await waitForSnapshotArchive(org, snapshotId, () =>
      log.info("Building snapshot archive..."),
    );

    log.info(`Downloading snapshot ${snapshotId}...`);
    const response = await openSnapshotArchive(org, snapshotId);
    if (!response.body) {
      throw new ApiError(
        "Snapshot archive response had no body",
        response.status,
        "Empty response body",
        `snapshots/${snapshotId}/archive/`,
      );
    }

    const output = resolve(this.cwd, flags.output ?? DEFAULT_OUTPUT);
    const imageCount = await extractZipStream(
      response.body as unknown as AsyncIterable<Uint8Array>,
      output,
    );
    if (imageCount === 0) {
      log.warn(
        `No images were extracted from snapshot ${snapshotId} — the archive may be empty or corrupt.`,
      );
    }

    yield new CommandOutput({
      org,
      snapshotId,
      output,
      imageCount,
    });
    return {
      hint: `Downloaded ${imageCount} image(s) from snapshot ${snapshotId} to ${output}`,
    };
  },
});
