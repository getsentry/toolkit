/**
 * sentry event attachment download
 *
 * Download one file attached to an event and write it to a local file.
 */

import { resolve } from "node:path";
import type { SentryContext } from "../../../context.js";
import { EventAttachmentDownloadSchema } from "../../../generated/output-schemas/event.js";
import {
  downloadEventAttachment,
  getEventAttachment,
} from "../../../lib/api-client.js";
import { sentry } from "../../../lib/app-identity.js";
import { buildCommand } from "../../../lib/command.js";
import {
  ORG_PROJECT_TARGET,
  parseFilePath,
} from "../../../lib/completion-target.js";
import {
  downloadToStdout,
  OVERWRITE_ALIASES,
  OVERWRITE_FLAG,
  STDOUT_OUTPUT,
  safeFileName,
  writeDownloadFile,
} from "../../../lib/download-output.js";
import { ContextError, ValidationError } from "../../../lib/errors.js";
import {
  attachmentDetailRows,
  untrustedTableCell,
  withDownloadUrl,
} from "../../../lib/event-attachments.js";
import { mdKvTable, renderMarkdown } from "../../../lib/formatters/markdown.js";
import { CommandOutput } from "../../../lib/formatters/output.js";
import {
  type BoundArguments,
  boundArguments,
} from "../../../lib/positional-parse.js";
import { isAllDigits } from "../../../lib/utils.js";
import type { EventViewAttachment } from "../../../types/index.js";
import {
  type AttachmentEvent,
  type AttachmentEventInput,
  parseAttachmentEventInput,
  resolveAttachmentEvent,
} from "./list.js";

const usageHint = () =>
  sentry`event attachment download [<org>/<project>/]<event-id> <attachment-id>`;

/** An event and one of its attachments, as `download` and `view` take them. */
export type AttachmentInput = {
  readonly event: AttachmentEventInput;
  readonly attachmentId: string;
};

/** {@link AttachmentInput} with the event resolved to its org and project. */
export type ResolvedAttachment = AttachmentEvent & {
  readonly attachmentId: string;
};

/** What was downloaded, and where it was written. */
type DownloadResult = EventViewAttachment & { output: string };

/**
 * Parse `[<org>/<project>/]<event-id> <attachment-id>`: the last argument is
 * the attachment ID, and the ones before it name the event, as for
 * `event attachment list`.
 *
 * @param usage - The command's usage, for errors
 * @throws {ContextError} When the event ID or the attachment ID is missing
 * @throws {ValidationError} When an ID or the target is invalid
 */
export function parseAttachmentInput(
  args: readonly string[],
  usage: string,
): AttachmentInput {
  const eventArgs = args.slice(0, -1);
  const attachmentId = args.at(-1)?.trim();
  if (eventArgs.length === 0 || !attachmentId) {
    throw new ContextError("Event ID and attachment ID", usage, [
      `Use '${sentry`event attachment list <event-id>`}' to find attachment IDs`,
    ]);
  }
  if (!isAllDigits(attachmentId)) {
    throw new ValidationError(
      `Invalid attachment ID '${attachmentId}'. Use the numeric ID from '${sentry`event attachment list`}'.`,
      "attachment-id",
    );
  }
  return {
    event: parseAttachmentEventInput(eventArgs, usage),
    attachmentId,
  };
}

/** Resolve the event of an {@link AttachmentInput}, keeping its attachment ID. */
export async function resolveAttachment(
  input: AttachmentInput,
  cwd: string,
  usage: string,
): Promise<ResolvedAttachment> {
  return {
    ...(await resolveAttachmentEvent(input.event, cwd, usage)),
    attachmentId: input.attachmentId,
  };
}

/**
 * The default file name: the attachment's own name made safe, or
 * `attachment-<id>` when nothing of it is usable. Attachment names come from
 * whoever sent the event, which is why an existing file is not replaced
 * without --force.
 */
export function defaultOutputName(attachment: {
  id: string;
  name: string;
}): string {
  return safeFileName(attachment.name) ?? `attachment-${attachment.id}`;
}

function formatDownloadResult(data: DownloadResult): string {
  return renderMarkdown(
    mdKvTable([
      ...attachmentDetailRows(data),
      ["Saved to", untrustedTableCell(data.output)],
    ]),
  );
}

export const downloadCommand = buildCommand({
  docs: {
    brief: "Download an event attachment",
    fullDescription:
      "Download one file attached to an event, such as a screenshot or a " +
      "minidump, and write it to a local file.\n\n" +
      "The file takes the attachment's name in the current directory unless " +
      "--output names another path, and --output - writes the bytes to " +
      "stdout. An existing file is replaced only with --force. Find " +
      "attachment IDs with 'sentry event attachment list'.\n\n" +
      "Target the event like 'sentry event view' does: " +
      "[<org>/<project>/]<event-id>, or a Sentry event URL. Without a " +
      "project, the event is looked up in your organizations.",
    examples: [
      {
        description: "Download an attachment",
        run: "event attachment download my-org/my-project/abc123def456abc123def456abc12345 123456",
      },
      {
        description: "Choose where the file goes",
        run: "event attachment download abc123def456abc123def456abc12345 123456 --output ./screenshot.png",
      },
      {
        description: "Write the attachment to stdout",
        run: "event attachment download abc123def456abc123def456abc12345 123456 --output - > screenshot.png",
      },
    ],
  },
  output: {
    human: formatDownloadResult,
    schema: EventAttachmentDownloadSchema,
  },
  parameters: {
    positional: boundArguments({
      placeholder: "org/project/event-id attachment-id",
      brief:
        "[<org>/<project>/]<event-id> <attachment-id> - The event and the attachment's numeric ID",
      kind: ORG_PROJECT_TARGET,
      parse: (args) => parseAttachmentInput(args, usageHint()),
      resolve: (input, context) =>
        resolveAttachment(input, context.cwd, usageHint()),
    }),
    flags: {
      output: {
        kind: "parsed",
        parse: parseFilePath,
        brief:
          "Output path, or - for stdout (default: the attachment's name in the current directory)",
        optional: true,
      },
      force: OVERWRITE_FLAG,
    },
    aliases: { ...OVERWRITE_ALIASES, o: "output" },
  },
  async *func(
    this: SentryContext,
    flags: { readonly output?: string; readonly force: boolean },
    args: BoundArguments<AttachmentInput, ResolvedAttachment>,
  ) {
    const target = await args.resolved;
    const { org, project, eventId } = target;
    if (flags.output === STDOUT_OUTPUT) {
      yield* downloadToStdout(await downloadEventAttachment(target));
      return;
    }
    const metadata = await getEventAttachment(target);
    const output = resolve(
      this.cwd,
      flags.output ?? defaultOutputName(metadata),
    );
    await writeDownloadFile(
      output,
      () => downloadEventAttachment(target),
      flags.force,
    );

    const attachment = await withDownloadUrl(org, project, eventId, metadata);
    yield new CommandOutput<DownloadResult>({ ...attachment, output });
    return { hint: `Downloaded attachment ${metadata.id} to ${output}` };
  },
});
