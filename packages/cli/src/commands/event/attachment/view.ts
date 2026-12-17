/**
 * sentry event attachment view
 *
 * Show one file attached to an event in the terminal: its text, or the image
 * itself on terminals with kitty or sixel graphics.
 */

import { isUtf8 } from "node:buffer";
import type { SentryContext } from "../../../context.js";
import { EventAttachmentViewSchema } from "../../../generated/output-schemas/event.js";
import {
  getEventAttachment,
  getEventAttachmentBytes,
} from "../../../lib/api-client.js";
import { sentry } from "../../../lib/app-identity.js";
import { buildCommand } from "../../../lib/command.js";
import { ORG_PROJECT_TARGET } from "../../../lib/completion-target.js";
import {
  attachmentDetailRows,
  withDownloadUrl,
} from "../../../lib/event-attachments.js";
import { mdKvTable, renderMarkdown } from "../../../lib/formatters/markdown.js";
import { formatBytes } from "../../../lib/formatters/numbers.js";
import { CommandOutput } from "../../../lib/formatters/output.js";
import { sanitizeTerminalText } from "../../../lib/formatters/strip-ansi.js";
import {
  type BoundArguments,
  boundArguments,
} from "../../../lib/positional-parse.js";
import { terminalImage } from "../../../lib/terminal-image.js";
import type { EventViewAttachment } from "../../../types/index.js";
import {
  type AttachmentInput,
  parseAttachmentInput,
  type ResolvedAttachment,
  resolveAttachment,
} from "./download.js";

const usageHint = () =>
  sentry`event attachment view [<org>/<project>/]<event-id> <attachment>`;

/**
 * Largest attachment the command reads into memory. Larger ones are shown as
 * metadata, with a hint to download them.
 */
const MAX_VIEW_BYTES = 10 * 1024 * 1024;

/** The attachment, its text, and an inline image for the terminal. */
type ViewResult = EventViewAttachment & {
  content: string | null;
  /** Kitty or sixel escape sequence. Human output only. */
  image?: string;
};

/**
 * The bytes as text, or `null` when they are not UTF-8 text. A NUL byte marks
 * binary data, since text formats don't contain one.
 */
export function attachmentText(bytes: Uint8Array): string | null {
  if (bytes.includes(0) || !isUtf8(bytes)) {
    return null;
  }
  return new TextDecoder().decode(bytes);
}

function formatViewResult(data: ViewResult): string {
  const table = renderMarkdown(mdKvTable(attachmentDetailRows(data)));
  if (data.image) {
    return `${table}\n${data.image}\n`;
  }
  if (data.content !== null) {
    // Tabs are control characters to the sanitizer; keep their spacing.
    const text = sanitizeTerminalText(data.content.replaceAll("\t", "    "));
    return `${table}\n${text}${text.endsWith("\n") ? "" : "\n"}`;
  }
  return table;
}

export const viewCommand = buildCommand({
  docs: {
    brief: "Show an event attachment in the terminal",
    fullDescription:
      "Show one file attached to an event. Text attachments, such as logs, " +
      "are printed with terminal control characters removed. PNG and JPEG " +
      "images are drawn inline on terminals with kitty or sixel graphics, " +
      "but not in --json mode or when stdout isn't a terminal. Other files, " +
      `and files over ${formatBytes(MAX_VIEW_BYTES)}, are shown as metadata ` +
      "with a hint to download them.\n\n" +
      "With --json, the attachment's metadata is printed, plus its text as " +
      "content, or null for images and other binary files. With --fields " +
      "that leave out content, the file itself isn't downloaded.\n\n" +
      "Name the attachment by its numeric ID or its file name, as 'sentry " +
      "event attachment list' shows them. A name that more than one " +
      "attachment has is an error that lists their IDs.\n\n" +
      "Target the event like 'sentry event view' does: " +
      "[<org>/<project>/]<event-id>, or a Sentry event URL. Without a " +
      "project, the event is looked up in your organizations.",
    examples: [
      {
        description: "Show an attachment",
        run: "event attachment view my-org/my-project/abc123def456abc123def456abc12345 123456",
      },
      {
        description: "Show an attachment by its file name",
        run: "event attachment view abc123def456abc123def456abc12345 app.log",
      },
      {
        description: "Read a text attachment as JSON",
        run: "event attachment view abc123def456abc123def456abc12345 123456 --json --fields name,content",
      },
    ],
  },
  output: {
    human: formatViewResult,
    schema: EventAttachmentViewSchema,
    jsonExclude: ["image"],
  },
  parameters: {
    positional: boundArguments({
      placeholder: "org/project/event-id attachment",
      brief:
        "[<org>/<project>/]<event-id> <attachment> - The event, and the attachment's numeric ID or file name",
      kind: ORG_PROJECT_TARGET,
      parse: (args) => parseAttachmentInput(args, usageHint()),
      resolve: (input, context) =>
        resolveAttachment(input, context.cwd, usageHint()),
    }),
  },
  async *func(
    this: SentryContext,
    flags: { readonly json?: boolean; readonly fields?: string[] },
    args: BoundArguments<AttachmentInput, ResolvedAttachment>,
  ) {
    const target = await args.resolved;
    const { org, project, eventId } = target;
    const metadata = target.details ?? (await getEventAttachment(target));
    const attachment = await withDownloadUrl(org, project, eventId, metadata);
    const download = sentry`event attachment download ${org}/${project}/${eventId} ${metadata.id}`;

    if (metadata.size > MAX_VIEW_BYTES) {
      yield new CommandOutput<ViewResult>({ ...attachment, content: null });
      return {
        hint: `Too large to show here (${formatBytes(metadata.size)}). Download it with '${download}'.`,
      };
    }

    if (
      flags.json &&
      flags.fields?.length &&
      !flags.fields.includes("content")
    ) {
      yield new CommandOutput<ViewResult>({ ...attachment, content: null });
      return;
    }

    const bytes = await getEventAttachmentBytes(target);
    const image =
      flags.json || !this.stdout.isTTY
        ? undefined
        : terminalImage(bytes, metadata.mimetype);
    if (image) {
      yield new CommandOutput<ViewResult>({
        ...attachment,
        content: null,
        image,
      });
      return;
    }

    const content = attachmentText(bytes);
    yield new CommandOutput<ViewResult>({ ...attachment, content });
    if (content === null) {
      return { hint: `Binary file. Download it with '${download}'.` };
    }
    return;
  },
});
