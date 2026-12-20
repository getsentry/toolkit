/**
 * Event attachment helpers for `sentry event view`.
 *
 * Listing uses {@link listEventAttachments}; each `download` value is an
 * absolute authenticated API URL. JSON output never carries file bytes.
 */

import { inlineCode, tableCell, text } from "@sentry/toolkit-core/markdown";
import type { EventAttachmentDetailsResponse } from "@sentry/api";
import { API_BASE_PATH } from "@sentry/api/client";
import type { EventViewAttachment, SentryEvent } from "../types/index.js";
import { listEventAttachments } from "./api-client.js";
import { sentry } from "./app-identity.js";
import { renderMarkdown } from "./formatters/markdown.js";
import { formatBytes } from "./formatters/numbers.js";
import { sanitizeTerminalText } from "./formatters/strip-ansi.js";
import { logger } from "./logger.js";
import { resolveOrgRegion } from "./region.js";
import { getApiBaseUrl } from "./sentry-client.js";

const log = logger.withTag("event.view");

type EventWithOptionalProject = SentryEvent & {
  project?: string | { slug?: string | null } | null;
  projectSlug?: string | null;
};

type AttachmentTarget = {
  apiBase: string;
  org: string;
  project: string;
  eventId: string;
};

/**
 * Best-effort project slug from an event payload.
 *
 * Event detail usually only has numeric `projectID`. Some responses also
 * include `projectSlug` or a nested `project` object/string.
 */
export function eventProjectSlug(event: SentryEvent): string | undefined {
  const { project, projectSlug } = event as EventWithOptionalProject;
  if (typeof projectSlug === "string" && projectSlug.length > 0) {
    return projectSlug;
  }
  if (typeof project === "string" && project.length > 0) {
    return project;
  }
  if (project && typeof project === "object") {
    const slug = project.slug;
    if (typeof slug === "string" && slug.length > 0) {
      return slug;
    }
  }
  return;
}

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === "/") {
    end -= 1;
  }
  return value.slice(0, end);
}

function attachmentDownloadUrl(
  target: AttachmentTarget,
  attachmentId: string,
): string {
  const origin = trimTrailingSlashes(target.apiBase);
  const path = [
    "projects",
    target.org,
    target.project,
    "events",
    target.eventId,
    "attachments",
    attachmentId,
  ]
    .map(encodeURIComponent)
    .join("/");
  return `${origin}${API_BASE_PATH}/${path}/?download=1`;
}

async function resolveAttachmentApiBase(org: string): Promise<string> {
  try {
    return await resolveOrgRegion(org);
  } catch (error) {
    log.debug("Failed to resolve region for attachment download URL", error);
    return getApiBaseUrl();
  }
}

/**
 * Best-effort attachment metadata with absolute download URLs.
 *
 * Event rendering remains available when the project is unknown or attachment
 * lookup fails.
 *
 * @param org - Organization slug
 * @param project - Project slug, when known
 * @param eventId - Event ID
 * @returns Attachment metadata, or an empty array when unavailable
 */
export async function loadEventAttachments(
  org: string,
  project: string | undefined,
  eventId: string,
): Promise<EventViewAttachment[]> {
  if (!project) {
    return [];
  }

  let attachments: EventAttachmentDetailsResponse[];
  try {
    attachments = await listEventAttachments(org, project, eventId);
  } catch (error) {
    log.debug("Failed to fetch attachments for event", error);
    return [];
  }
  return await withDownloadUrls(org, project, eventId, attachments);
}

/**
 * Add each attachment's absolute authenticated download URL.
 *
 * @param org - Organization slug
 * @param project - Project slug
 * @param eventId - Event ID
 * @param attachments - The event's attachments
 */
export async function withDownloadUrls(
  org: string,
  project: string,
  eventId: string,
  attachments: EventAttachmentDetailsResponse[],
): Promise<EventViewAttachment[]> {
  if (attachments.length === 0) {
    return [];
  }

  const apiBase = await resolveAttachmentApiBase(org);
  const target = {
    org,
    project,
    eventId,
    apiBase,
  };
  return attachments.map((attachment) => ({
    ...attachment,
    download: attachmentDownloadUrl(target, attachment.id),
  }));
}

/** {@link withDownloadUrls} for one attachment. */
export async function withDownloadUrl(
  org: string,
  project: string,
  eventId: string,
  attachment: EventAttachmentDetailsResponse,
): Promise<EventViewAttachment> {
  const apiBase = await resolveAttachmentApiBase(org);
  return {
    ...attachment,
    download: attachmentDownloadUrl(
      { org, project, eventId, apiBase },
      attachment.id,
    ),
  };
}

/**
 * A sender-chosen value, such as an attachment name, as a literal table cell:
 * no Markdown links or emphasis, and no terminal control sequences.
 */
export function untrustedTableCell(value: string): string {
  return tableCell(sanitizeTerminalText(value));
}

/** The `mdKvTable` rows that `event attachment view` and `download` show. */
export function attachmentDetailRows(
  attachment: EventAttachmentDetailsResponse,
): [string, string][] {
  return [
    ["Attachment ID", attachment.id],
    ["Name", untrustedTableCell(attachment.name)],
    [
      "MIME Type",
      attachment.mimetype ? untrustedTableCell(attachment.mimetype) : "—",
    ],
    ["Size", formatBytes(attachment.size)],
  ];
}

function formatAttachment(attachment: EventAttachmentDetailsResponse): string {
  const details = [attachment.mimetype, formatBytes(attachment.size)]
    .filter(Boolean)
    .join(", ");
  const name = text(attachment.name);
  return `- ${name}${details ? ` (${text(details)})` : ""} — ${inlineCode(attachment.id)}`;
}

/**
 * Human-readable attachments section, or empty string when there are none.
 */
export function formatEventAttachments(
  attachments: EventAttachmentDetailsResponse[],
): string {
  if (attachments.length === 0) {
    return "";
  }
  return renderMarkdown(
    ["### Attachments", "", ...attachments.map(formatAttachment)].join("\n"),
  );
}

/**
 * Footer hint with a copy-pasteable download command for the first attachment.
 */
export function attachmentDownloadHint(
  target: { org: string; project: string; eventId: string },
  attachments: EventViewAttachment[],
): string | undefined {
  const [first] = attachments;
  if (!first) {
    return;
  }
  const extra =
    attachments.length > 1 ? ` (${attachments.length - 1} more)` : "";
  return `Download attachment: ${sentry`event attachment download ${target.org}/${target.project}/${target.eventId} ${first.id}`}${extra}`;
}
