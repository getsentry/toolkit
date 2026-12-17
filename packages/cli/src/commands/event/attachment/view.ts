/**
 * sentry event attachment view
 *
 * Show one file attached to an event in the terminal: its text, or the image
 * itself on terminals with kitty or sixel graphics.
 */

import { isUtf8 } from "node:buffer";
import stringWidth from "string-width";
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
import {
  highlightCode,
  supportsHighlightLanguage,
} from "../../../lib/formatters/highlight.js";
import {
  divider,
  mdKvTable,
  renderMarkdown,
} from "../../../lib/formatters/markdown.js";
import { formatBytes } from "../../../lib/formatters/numbers.js";
import { CommandOutput } from "../../../lib/formatters/output.js";
import { isPlainOutput } from "../../../lib/formatters/plain-detect.js";
import { sanitizeTerminalText } from "../../../lib/formatters/strip-ansi.js";
import { logger } from "../../../lib/logger.js";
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

const log = logger.withTag("event.attachment");

const usageHint = () =>
  sentry`event attachment view [<org>/<project>/]<event-id> <attachment>`;

/**
 * Largest attachment the command reads into memory. Larger ones are shown as
 * metadata, with a hint to download them.
 */
const MAX_VIEW_BYTES = 10 * 1024 * 1024;

/** Largest text that is syntax-highlighted; longer text is printed plain. */
const MAX_HIGHLIGHT_LENGTH = 1024 * 1024;

/** JSON MIME types: `application/json`, `text/x-json`, `application/ld+json`. */
const JSON_MIME_RE = /^(application|text)\/([\w.-]+\+)?(x-)?json$/;

/** highlight.js languages that leave text as it is. */
const PLAIN_LANGUAGES = new Set(["plaintext", "text", "txt"]);

/** The attachment, its text, and an inline image for the terminal. */
type ViewResult = EventViewAttachment & {
  content: string | null;
  /** Kitty or sixel escape sequence. Human output only. */
  image?: string;
  /** Print only the content, without the metadata. Human output only. */
  quiet?: boolean;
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

/**
 * The highlight.js language of a text attachment: JSON by its MIME type, else
 * its file extension, else its MIME subtype (`text/x-python`,
 * `application/xml`). `undefined` for plain text and unknown languages.
 */
export function attachmentLanguage(
  name: string,
  mimetype: string | null | undefined,
): string | undefined {
  const type = (mimetype?.split(";")[0] ?? "").trim().toLowerCase();
  if (JSON_MIME_RE.test(type)) {
    return "json";
  }
  const extension = name.includes(".")
    ? name.split(".").pop()?.toLowerCase()
    : undefined;
  const subtype = type.split("/")[1]?.replace(/^x-/, "");
  return [extension, subtype].find(
    (language): language is string =>
      !!language &&
      !PLAIN_LANGUAGES.has(language) &&
      supportsHighlightLanguage(language),
  );
}

/** JSON text indented for reading, or the text as it is when it isn't JSON. */
function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch (error) {
    log.debug("JSON attachment does not parse; showing it as it is", error);
    return text;
  }
}

/**
 * The attachment's text for the terminal. On a styled terminal, JSON is
 * indented, and known languages are highlighted after the sanitizer has
 * removed the sender's control characters. Plain output gets the text as it is.
 */
function formatContent(data: ViewResult, content: string): string {
  const language =
    isPlainOutput() || content.length > MAX_HIGHLIGHT_LENGTH
      ? undefined
      : attachmentLanguage(data.name, data.mimetype);
  const raw = language === "json" ? prettyJson(content) : content;
  // Tabs are control characters to the sanitizer; keep their spacing. The
  // output writer adds the final newline.
  const text = sanitizeTerminalText(raw.replaceAll("\t", "    ")).replace(
    /\n$/,
    "",
  );
  return language ? highlightCode(text, language) : text;
}

function formatViewResult(data: ViewResult): string {
  let body = "";
  if (data.image) {
    body = data.image;
  } else if (data.content !== null) {
    body = formatContent(data, data.content);
  }
  if (data.quiet) {
    return body;
  }
  const table = renderMarkdown(mdKvTable(attachmentDetailRows(data)));
  if (!body) {
    return table;
  }
  const width = stringWidth(table.split("\n")[0] ?? "");
  return `${table}\n${divider(width)}\n${body}`;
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
      "On a terminal with colors, JSON is indented and highlighted, and " +
      "text whose file extension or MIME type names a known language is " +
      "highlighted. Piped output is the text as it is. A line separates " +
      "the metadata from the content; --quiet prints only the content.\n\n" +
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
        description: "Print only the attachment's content",
        run: "event attachment view abc123def456abc123def456abc12345 app.log --quiet",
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
    jsonExclude: ["image", "quiet"],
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
    flags: {
      quiet: {
        kind: "boolean",
        brief: "Print only the attachment's content, without its metadata",
        default: false,
      },
    },
    aliases: { q: "quiet" },
  },
  async *func(
    this: SentryContext,
    flags: {
      readonly json?: boolean;
      readonly fields?: string[];
      readonly quiet: boolean;
    },
    args: BoundArguments<AttachmentInput, ResolvedAttachment>,
  ) {
    const target = await args.resolved;
    const { org, project, eventId } = target;
    const metadata = target.details ?? (await getEventAttachment(target));
    const attachment = {
      ...(await withDownloadUrl(org, project, eventId, metadata)),
      quiet: flags.quiet,
    };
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
