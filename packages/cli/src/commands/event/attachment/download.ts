/**
 * sentry event attachment download
 *
 * Download one file attached to an event and write it to a local file.
 */

import { resolve } from "node:path";
import type { EventAttachmentDetailsResponse } from "@sentry/api";
import type { SentryContext } from "../../../context.js";
import { EventAttachmentDownloadSchema } from "../../../generated/output-schemas/event.js";
import {
  downloadEventAttachment,
  getEventAttachment,
  listEventAttachments,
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
import { ContextError, ResolutionError } from "../../../lib/errors.js";
import {
  attachmentDetailRows,
  untrustedTableCell,
  withDownloadUrl,
} from "../../../lib/event-attachments.js";
import { mdKvTable, renderMarkdown } from "../../../lib/formatters/markdown.js";
import { formatBytes } from "../../../lib/formatters/numbers.js";
import { CommandOutput } from "../../../lib/formatters/output.js";
import { sanitizeTerminalText } from "../../../lib/formatters/strip-ansi.js";
import {
  boundArguments,
  type BoundArguments,
  formatArgs,
  type PositionalArg,
} from "../../../lib/positional-parse.js";
import { isAllDigits } from "../../../lib/utils.js";
import type { EventViewAttachment } from "../../../types/index.js";
import {
  type AttachmentEvent,
  type AttachmentEventInput,
  parseAttachmentEventInput,
  resolveAttachmentEvent,
} from "./list.js";

/** The arguments of `download` and `view`: an event, then one attachment. */
export const ATTACHMENT_ARGS: readonly PositionalArg[] = [
  { name: "event-id", prefix: "org/project" },
  { name: "attachment" },
];
const usageHint = () =>
  sentry`event attachment download ${formatArgs(ATTACHMENT_ARGS)}`;

/** An event and one of its attachments, as `download` and `view` take them. */
export type AttachmentInput = {
  readonly event: AttachmentEventInput;
  /** The attachment's numeric ID, or its file name. */
  readonly attachment: string;
};

/** {@link AttachmentInput} with the event and the attachment resolved. */
export type ResolvedAttachment = AttachmentEvent & {
  readonly attachmentId: string;
  /** The attachment's metadata, when finding it by name already read it. */
  readonly details?: EventAttachmentDetailsResponse;
};

/** What was downloaded, and where it was written. */
type DownloadResult = EventViewAttachment & { output: string };

/**
 * Parse `[<org>/<project>/]<event-id> <attachment>`: the last argument is the
 * attachment's ID or file name, and the ones before it name the event, as for
 * `event attachment list`.
 *
 * @param usage - The command's usage, for errors
 * @throws {ContextError} When the event or the attachment is missing
 * @throws {ValidationError} When the event ID or the target is invalid
 */
export function parseAttachmentInput(
  args: readonly string[],
  usage: string,
): AttachmentInput {
  const eventArgs = args.slice(0, -1);
  const attachment = args.at(-1)?.trim();
  if (eventArgs.length === 0 || !attachment) {
    throw new ContextError("Event ID and attachment", usage, [
      `Use '${sentry`event attachment list <event-id>`}' to find attachment IDs and names`,
    ]);
  }
  return { event: parseAttachmentEventInput(eventArgs, usage), attachment };
}

/**
 * The one attachment of the event with this file name.
 *
 * @throws {ResolutionError} When no attachment, or more than one, has the name
 */
async function findAttachmentByName(
  event: AttachmentEvent,
  name: string,
): Promise<EventAttachmentDetailsResponse> {
  const { org, project, eventId } = event;
  const attachments = await listEventAttachments(org, project, eventId);
  const matches = attachments.filter((attachment) => attachment.name === name);
  const [match] = matches;
  if (match && matches.length === 1) {
    return match;
  }
  const choices = matches.length > 0 ? matches : attachments;
  throw new ResolutionError(
    `Attachment '${sanitizeTerminalText(name)}'`,
    matches.length > 0
      ? "is ambiguous; pick one by ID"
      : `was not found on event ${eventId}`,
    sentry`event attachment list ${org}/${project}/${eventId}`,
    choices.map(
      (attachment) =>
        `${attachment.id}: ${sanitizeTerminalText(attachment.name)} (${formatBytes(attachment.size)})`,
    ),
  );
}

/**
 * Resolve the event of an {@link AttachmentInput}, and the attachment's ID.
 * A numeric argument is the ID; anything else is a file name, looked up in
 * the event's attachments.
 */
export async function resolveAttachment(
  input: AttachmentInput,
  cwd: string,
  usage: string,
): Promise<ResolvedAttachment> {
  const event = await resolveAttachmentEvent(input.event, cwd, usage);
  if (isAllDigits(input.attachment)) {
    return { ...event, attachmentId: input.attachment };
  }
  const details = await findAttachmentByName(event, input.attachment);
  return { ...event, attachmentId: details.id, details };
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
      "stdout. An existing file is replaced only with --force.\n\n" +
      "Name the attachment by its numeric ID or its file name, as 'sentry " +
      "event attachment list' shows them. A name that more than one " +
      "attachment has is an error that lists their IDs.\n\n" +
      "Target the event like 'sentry event view' does: " +
      "[<org>/<project>/]<event-id>, or a Sentry event URL. Without a " +
      "project, the event is looked up in your organizations.",
    examples: [
      {
        description: "Download an attachment",
        run: "event attachment download my-org/my-project/abc123def456abc123def456abc12345 123456",
      },
      {
        description: "Download an attachment by its file name",
        run: "event attachment download abc123def456abc123def456abc12345 screenshot.png",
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
      args: ATTACHMENT_ARGS,
      brief:
        "[<org>/<project>/]<event-id> <attachment> - The event, and the attachment's numeric ID or file name",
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
    const metadata = target.details ?? (await getEventAttachment(target));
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
