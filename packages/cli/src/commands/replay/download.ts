/**
 * sentry replay download
 *
 * Download a Session Replay recording as rrweb JSON: the flat event array
 * that rrweb-player and rrvideo consume.
 */

import { resolve } from "node:path";
import type { SentryContext } from "../../context.js";
import { ReplayDownloadOutputSchema } from "../../generated/output-schemas/replay.js";
import {
  getReplayRecordingSegments,
  resolveReplay,
} from "../../lib/api-client.js";
import { sentry } from "../../lib/app-identity.js";
import { buildCommand } from "../../lib/command.js";
import { parseFilePath } from "../../lib/completion-target.js";
import {
  downloadToStdout,
  OVERWRITE_ALIASES,
  OVERWRITE_FLAG,
  STDOUT_OUTPUT,
  writeDownloadFile,
} from "../../lib/download-output.js";
import { ApiError, ResolutionError } from "../../lib/errors.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { formatReplayDownloadResult } from "../../lib/formatters/replay.js";
import { logger } from "../../lib/logger.js";
import {
  hasFullSnapshot,
  rrwebDurationMs,
  toRRWebEvents,
} from "../../lib/replay-rrweb.js";
import { disableResponseCache } from "../../lib/response-cache.js";
import type { ReplayDetails } from "../../types/index.js";
import {
  type ReplayArguments,
  replayArguments,
  validateReplayProjectScope,
} from "./view.js";

type DownloadFlags = {
  readonly output?: string;
  readonly force: boolean;
};

const usageHint = () =>
  sentry`replay download [<org>/<project>/]<replay-id> | <replay-url>`;

const log = logger.withTag("replay.download");

export const downloadCommand = buildCommand({
  docs: {
    brief: "Download a Session Replay as rrweb JSON",
    fullDescription:
      "Download a Session Replay recording as rrweb JSON: a single flat, " +
      "time-ordered array of events that rrweb-player and rrvideo can play.\n\n" +
      "All recorded events are kept, including Sentry's custom events " +
      "(breadcrumbs, performance spans).\n\n" +
      "The file is <replay-id>.rrweb.json in the current directory unless " +
      "--output names another path, and --output - writes the JSON to " +
      "stdout. An existing file is replaced only with --force.\n\n" +
      "The replay is always read from Sentry, never from the response " +
      "cache, so a replay that is still recording comes with every segment " +
      "sent so far.\n\n" +
      "ID formats:\n" +
      "  <id>                     - auto-detect org from config or DSN\n" +
      "  <org>/<id>               - explicit organization\n" +
      "  <org>/<project>/<id>     - explicit org/project context\n" +
      "  <replay-url>             - parse org and replay ID from a Sentry URL",
    examples: [
      {
        description:
          "Download a replay as rrweb JSON to ./<replay-id>.rrweb.json",
        run: "replay download my-org/346789a703f6454384f1de473b8b9fcc",
      },
      {
        description: "Choose where the file goes",
        run: "replay download my-org/346789a703f6454384f1de473b8b9fcc --output ./replay.json",
      },
      {
        description: "Write the rrweb JSON to stdout",
        run: "replay download my-org/346789a703f6454384f1de473b8b9fcc --output - | jq length",
      },
      {
        description: "Download from a replay URL",
        run: "replay download https://sentry.io/organizations/my-org/explore/replays/346789a703f6454384f1de473b8b9fcc/",
      },
    ],
  },
  output: {
    human: formatReplayDownloadResult,
    schema: ReplayDownloadOutputSchema,
  },
  parameters: {
    positional: replayArguments("download", usageHint),
    flags: {
      output: {
        kind: "parsed",
        parse: parseFilePath,
        brief:
          "Output path, or - for stdout (default: <replay-id>.rrweb.json in the current directory)",
        optional: true,
      },
      force: OVERWRITE_FLAG,
    },
    aliases: { ...OVERWRITE_ALIASES, o: "output" },
  },
  async *func(
    this: SentryContext,
    flags: DownloadFlags,
    target: ReplayArguments,
  ) {
    // A replay still recording gains segments, and the replay record has no
    // "finished" flag to tell, so read it fresh rather than from the cache.
    disableResponseCache();
    const { cwd } = this;

    const resolved = await target.resolved;
    const { replayId } = resolved;

    let replay: ReplayDetails;
    try {
      replay = await resolveReplay(resolved.org, replayId, {
        projectSlugs: resolved.project ? [resolved.project] : undefined,
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        throw new ResolutionError(
          `Replay '${replayId}'`,
          "not found",
          sentry`replay download ${resolved.org}/${replayId}`,
          [
            "Check that you are querying the right organization",
            "The replay may be past your retention window",
          ],
        );
      }
      throw error;
    }

    await validateReplayProjectScope({
      org: resolved.org,
      project: resolved.project,
      expectedProjectId: resolved.projectData?.id,
      replayId,
      replay,
      command: "download",
    });

    if (replay.is_archived || !replay.project_id) {
      throw noRecordingError(resolved.org, replay.id);
    }

    // No expectedSegments hint: follow the cursor to the end so a stale
    // count_segments can't cut the download short.
    const segments = await getReplayRecordingSegments(
      resolved.org,
      String(replay.project_id),
      replay.id,
    );
    const events = toRRWebEvents(segments);
    if (events.length === 0) {
      throw noRecordingError(resolved.org, replay.id);
    }
    if (!hasFullSnapshot(events)) {
      log.warn(
        "This recording has no full DOM snapshot (e.g. a mobile replay), so rrweb players cannot render it.",
      );
    }

    if (flags.output === STDOUT_OUTPUT) {
      yield* downloadToStdout(JSON.stringify(events));
      return;
    }
    const output = resolve(cwd, flags.output ?? `${replay.id}.rrweb.json`);
    await writeDownloadFile(output, JSON.stringify(events), flags.force);

    yield new CommandOutput({
      org: resolved.org,
      replayId: replay.id,
      output,
      segmentCount: segments.length,
      eventCount: events.length,
      durationMs: rrwebDurationMs(events),
    });
    return { hint: `Downloaded replay ${replay.id} to ${output}` };
  },
});

/** The segments endpoint answers 200 [] for archived or expired recordings. */
function noRecordingError(org: string, replayId: string): ResolutionError {
  return new ResolutionError(
    `Replay '${replayId}'`,
    "has no recording to download",
    sentry`replay view ${org}/${replayId}`,
    ["The replay may be archived or past your retention window"],
  );
}
