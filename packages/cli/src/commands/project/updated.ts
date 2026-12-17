/**
 * Human output of `project rename` and `project set-platform`.
 */

import { inlineCode, text } from "@sentry/toolkit-core/markdown";
import { mdKvTable, renderMarkdown } from "../../lib/formatters/markdown.js";
import type { SentryProject } from "../../types/index.js";

/** Render an updated project under `heading`. */
export function formatUpdatedProject(
  heading: string,
  project: SentryProject,
): string {
  const rows: [string, string][] = [
    ["Slug", inlineCode(project.slug)],
    ["Name", text(project.name)],
    ["Platform", project.platform ? inlineCode(project.platform) : "—"],
  ];
  return renderMarkdown(`## ${text(heading)}\n\n${mdKvTable(rows)}`);
}
