/**
 * sentry event attachment list
 *
 * List the files attached to an event, such as screenshots, minidumps, and
 * view hierarchies, with each one's authenticated download URL.
 */

import { text } from "@sentry/toolkit-core/markdown";
import type { SentryContext } from "../../../context.js";
import { EventViewAttachmentSchema } from "../../../generated/output-schemas/event.js";
import { listEventAttachments } from "../../../lib/api-client.js";
import { sentry } from "../../../lib/app-identity.js";
import {
  type ParsedOrgProject,
  parseOrgProjectInput,
} from "../../../lib/arg-parsing.js";
import { buildCommand } from "../../../lib/command.js";
import { ORG_PROJECT_TARGET } from "../../../lib/completion-target.js";
import { ContextError } from "../../../lib/errors.js";
import { withDownloadUrls } from "../../../lib/event-attachments.js";
import { formatBytes } from "../../../lib/formatters/numbers.js";
import { arrayOf, CommandOutput } from "../../../lib/formatters/output.js";
import { type Column, formatTable } from "../../../lib/formatters/table.js";
import { ID_KINDS, parseIdArguments } from "../../../lib/id-arguments.js";
import {
  applyFreshFlag,
  FRESH_ALIASES,
  FRESH_FLAG,
} from "../../../lib/list-command.js";
import { logger } from "../../../lib/logger.js";
import {
  boundArguments,
  type BoundArguments,
  formatArgs,
  type PositionalArg,
} from "../../../lib/positional-parse.js";
import { applySentryUrlContext } from "../../../lib/sentry-url-parser.js";
import type { EventViewAttachment } from "../../../types/index.js";
import { fetchEventWithContext, resolveEventTarget } from "../view.js";

const ARGS: readonly PositionalArg[] = [
  { name: "event-id", prefix: "org/project" },
];
const usageHint = () => sentry`event attachment list ${formatArgs(ARGS)}`;

/** An event named by the arguments, before its project is resolved. */
export type AttachmentEventInput = {
  /** The event ID, validated */
  readonly eventId: string;
  readonly target: ParsedOrgProject;
  /** Server of a pasted Sentry URL, for `applySentryUrlContext` */
  readonly baseUrl?: string | undefined;
  /** Warnings to log, such as for reversed arguments */
  readonly warnings: readonly string[];
};

/** The event whose attachments to read. */
export type AttachmentEvent = {
  readonly org: string;
  readonly project: string;
  readonly eventId: string;
};

/**
 * Parse `[<org>/<project>/]<event-id>`, the event ID forms of `event view`.
 *
 * @throws {ContextError} When the event ID is missing
 * @throws {ValidationError} When the event ID or the target is invalid
 */
export function parseAttachmentEventInput(
  args: readonly string[],
  usage: string,
): AttachmentEventInput {
  const parsed = parseIdArguments(args, ID_KINDS.event, {
    usageHint: usage,
    needsProject: true,
  });
  const [eventId] = parsed.ids;
  if (eventId === undefined) {
    throw new ContextError("Event ID", usage);
  }
  const target = parseOrgProjectInput(parsed.target);
  return {
    eventId,
    target: target.parsed,
    baseUrl: parsed.baseUrl ?? target.baseUrl,
    warnings: parsed.warnings,
  };
}

/**
 * Find the event's org and project, the way `event view` does: from the
 * target, or by looking the event up when the target names no project.
 * The event is then fetched there, so a wrong project (an auto-detected
 * default or DSN, say) falls back to the event's real one, as in
 * `event view`, before the project-scoped attachment requests.
 *
 * @throws {ContextError} When no org and project can be found
 * @throws {ResolutionError} When the event is in no accessible project
 */
export async function resolveAttachmentEvent(
  input: AttachmentEventInput,
  cwd: string,
  usage: string,
): Promise<AttachmentEvent> {
  if (input.baseUrl) {
    applySentryUrlContext(input.baseUrl);
  }
  for (const warning of input.warnings) {
    logger.withTag("event.attachment").warn(warning);
  }
  const target = await resolveEventTarget({
    parsed: input.target,
    eventId: input.eventId,
    cwd,
  });
  if (!target) {
    throw new ContextError("Organization and project", usage);
  }
  const { org, project } = await fetchEventWithContext(
    target.prefetchedEvent ?? null,
    target.org,
    target.project,
    input.eventId,
  );
  return { org, project, eventId: input.eventId };
}

const COLUMNS: Column<EventViewAttachment>[] = [
  { header: "ID", value: (attachment) => attachment.id },
  { header: "NAME", value: (attachment) => text(attachment.name) },
  { header: "TYPE", value: (attachment) => attachment.type },
  { header: "MIME TYPE", value: (attachment) => attachment.mimetype ?? "" },
  {
    header: "SIZE",
    value: (attachment) => formatBytes(attachment.size),
    align: "right",
  },
];

function formatAttachmentList(attachments: EventViewAttachment[]): string {
  return attachments.length > 0
    ? formatTable(attachments, COLUMNS)
    : "No attachments found.";
}

export const listCommand = buildCommand({
  docs: {
    brief: "List an event's attachments",
    fullDescription:
      "List the files attached to an event, such as screenshots, minidumps, " +
      "and view hierarchies.\n\n" +
      "JSON output includes each attachment's metadata and an absolute " +
      "authenticated download URL. Download one with " +
      "'sentry event attachment download'.\n\n" +
      "Target the event like 'sentry event view' does: " +
      "[<org>/<project>/]<event-id>, or a Sentry event URL. Without a " +
      "project, the event is looked up in your organizations.",
    examples: [
      {
        description: "List an event's attachments",
        run: "event attachment list my-org/my-project/abc123def456abc123def456abc12345",
      },
      {
        description: "Find the project from the event ID",
        run: "event attachment list abc123def456abc123def456abc12345",
      },
      {
        description: "Select JSON fields",
        run: "event attachment list abc123def456abc123def456abc12345 --json --fields id,name,download",
      },
    ],
  },
  output: {
    human: formatAttachmentList,
    schema: arrayOf(EventViewAttachmentSchema),
  },
  parameters: {
    positional: boundArguments({
      args: ARGS,
      brief: "[<org>/<project>/]<event-id> - The event",
      kind: ORG_PROJECT_TARGET,
      parse: (args) => parseAttachmentEventInput(args, usageHint()),
      resolve: (input, context) =>
        resolveAttachmentEvent(input, context.cwd, usageHint()),
    }),
    flags: { fresh: FRESH_FLAG },
    aliases: { ...FRESH_ALIASES },
  },
  async *func(
    this: SentryContext,
    flags: { readonly fresh: boolean },
    args: BoundArguments<AttachmentEventInput, AttachmentEvent>,
  ) {
    applyFreshFlag(flags);
    const { org, project, eventId } = await args.resolved;
    const attachments = await withDownloadUrls(
      org,
      project,
      eventId,
      await listEventAttachments(org, project, eventId),
    );
    yield new CommandOutput(attachments);
    const [first] = attachments;
    return first
      ? {
          hint: `Download one: ${sentry`event attachment download ${org}/${project}/${eventId} ${first.id}`}`,
        }
      : {};
  },
});
