/** `sentry local tail`: show what a Local session captured, then follow it. */

import type { InferOutput } from "valibot";
import type { SentryContext } from "../../context.js";
import { buildCommand } from "../../lib/command.js";
import type { FilterValue } from "../../lib/formatters/local.js";
import { logger } from "../../lib/logger.js";
import { createRecordStream } from "../../lib/record-stream.js";
import type {
  LocalObservation,
  LocalSessionViewSchema,
} from "../../output-schemas/local.js";
import {
  controlJson,
  describeSession,
  SESSION_REFERENCE_POSITIONAL,
  sessionNotFoundError,
  singleReference,
} from "./management.js";
import { createProcessPrefixes } from "./output-capture.js";
import {
  consumeSSE,
  LOCAL_ATTRIBUTES_FLAG,
  LOCAL_FILTER_FLAG,
  LOCAL_TAIL_OUTPUT,
} from "./server.js";

type TailFlags = {
  readonly attributes: boolean;
  readonly filter?: FilterValue[];
  readonly json: boolean;
  readonly once: boolean;
  readonly fields?: string[];
};

export const tailCommand = buildCommand({
  docs: {
    brief: "Show what a session captured, then follow it",
    fullDescription:
      "Print what a Local session holds: the lines your app printed, and its\n" +
      "errors, traces, and logs, as 'sentry local run' shows them. Then\n" +
      "follow the session until it closes or you press Ctrl-C.\n\n" +
      "A closed session prints what it still holds and exits. Use\n" +
      "--once to do the same with an open one.",
    examples: [
      {
        description: "Start an app in the background, then watch its output",
        run: [
          "local run --session web --detach -- npm run dev",
          "local tail web",
        ],
      },
      {
        description: "Print what the session holds now, and exit",
        run: "local tail web --once",
      },
      { description: "Only show errors", run: "local tail web -f error" },
      {
        description: "Print it as JSON records",
        run: "local tail web --once --json",
      },
    ],
  },
  auth: false,
  // It reads only the loopback daemon, so a `.sentryclirc` URL is never used.
  skipRcUrlCheck: true,
  streams: true,
  output: LOCAL_TAIL_OUTPUT,
  parameters: {
    flags: {
      filter: LOCAL_FILTER_FLAG,
      attributes: LOCAL_ATTRIBUTES_FLAG,
      once: {
        kind: "boolean",
        brief: "Print what the session holds, then exit",
        default: false,
      },
    },
    aliases: { f: "filter", a: "attributes" },
    positional: SESSION_REFERENCE_POSITIONAL,
  },
  async *func(this: SentryContext, flags: TailFlags, ...parts: string[]) {
    const reference = singleReference(parts);
    const session = await controlJson<
      InferOutput<typeof LocalSessionViewSchema>
    >(
      `/sessions/${encodeURIComponent(reference)}`,
      {},
      { notFound: () => sessionNotFoundError(reference) },
    );
    logger.info(
      `Session ${session.label} (${describeSession(session.state, session.createdAt)})`,
    );

    const records = createRecordStream<LocalObservation>();
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    try {
      yield* records.until(
        consumeSSE({
          activeFilters: new Set(flags.filter),
          showAttributes: flags.attributes,
          signal: controller.signal,
          // Without a lease, so the tail never keeps the session open.
          streamUrl: session.streamUrl,
          url: new URL(session.streamUrl).origin,
          useJson: flags.json,
          onRecord: records.push,
          reader: {
            once: flags.once,
            onLine: (line) => this.stdout.write(`${line}\n`),
            outputPrefix: createProcessPrefixes(
              (session.processes ?? []).map(({ name }) => name),
            ),
          },
        }),
      );
    } finally {
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
    }
  },
});
