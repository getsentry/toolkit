/**
 * Human output of the `sentry platform` commands.
 */

import { text } from "@sentry/toolkit-core/markdown";
import { sentry } from "../app-identity.js";
import type { PlatformInfo } from "../release-registry.js";
import { muted } from "./colors.js";
import { mdKvTable, renderMarkdown } from "./markdown.js";
import { formatTable } from "./table.js";

/** `platform list`: one row per platform, then the count. */
export function formatPlatformList(platforms: readonly PlatformInfo[]): string {
  if (platforms.length === 0) {
    return muted("No platforms match that search.");
  }
  const table = formatTable(
    [...platforms],
    [
      { header: "PLATFORM", value: (p) => text(p.platform) },
      { header: "SDK", value: (p) => text(p.sdk ?? "—") },
      { header: "PACKAGE", value: (p) => text(p.package ?? "—") },
      { header: "WIZARD", value: (p) => text(p.wizard ?? "—") },
    ],
  );
  const count = platforms.length;
  return `${table}\n${count} platform${count === 1 ? "" : "s"}`;
}

/** `platform view`: the platform's SDK, package, and wizard. */
export function formatPlatformView(platform: PlatformInfo): string {
  const rows: [string, string | null][] = [
    ["SDK", platform.sdk ?? "No public SDK"],
    ["Package", platform.package],
    ["Latest version", platform.version],
    ["Wizard", platform.wizard && sentry`wizard ${platform.wizard}`],
    ["Repository", platform.repoUrl],
    ["Docs", platform.docsUrl],
  ];
  return renderMarkdown(
    [
      `## ${text(platform.platform)}`,
      "",
      mdKvTable(rows.map(([label, value]) => [label, value && text(value)])),
    ].join("\n"),
  );
}
