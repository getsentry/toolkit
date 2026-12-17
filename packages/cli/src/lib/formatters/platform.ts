/**
 * Human output of the `sentry platform` commands.
 */

import { text } from "@sentry/toolkit-core/markdown";
import { sentry } from "../app-identity.js";
import type { PlatformDetectOutput } from "../../output-schemas/platform.js";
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

type DetectRow = {
  readonly app: string;
  readonly candidate: PlatformDetectOutput["apps"][number]["candidates"][number];
};

function evidenceSummary(evidence: readonly string[]): string {
  const [first, ...rest] = evidence;
  return rest.length > 0 ? `${first} (+${rest.length} more)` : (first ?? "");
}

/**
 * `platform detect`: one row per high or medium candidate, then the apps
 * that already use Sentry. Low candidates are only counted; `--json` lists
 * them.
 */
export function formatPlatformDetect(result: PlatformDetectOutput): string {
  const rows: DetectRow[] = [];
  let hidden = 0;
  for (const app of result.apps) {
    let first = true;
    for (const candidate of app.candidates) {
      if (!app.platforms.includes(candidate.platform)) {
        hidden += 1;
        continue;
      }
      rows.push({ app: first ? app.path || "." : "", candidate });
      first = false;
    }
  }
  const lines: string[] = [];
  if (rows.length === 0) {
    lines.push(muted(`No likely platform found in ${result.path}.`));
  } else {
    lines.push(
      formatTable(rows, [
        { header: "APP", value: (r) => text(r.app) },
        { header: "PLATFORM", value: (r) => text(r.candidate.platform) },
        { header: "LEVEL", value: (r) => text(r.candidate.level) },
        {
          header: "CONFIDENCE",
          value: (r) => `${Math.round(r.candidate.confidence * 100)}%`,
          align: "right",
        },
        { header: "WIZARD", value: (r) => text(r.candidate.wizard ?? "—") },
        {
          header: "EVIDENCE",
          value: (r) => text(evidenceSummary(r.candidate.evidence)),
        },
      ]),
    );
  }
  const withSentry = result.apps.filter((app) => app.sentrySdks.length > 0);
  if (withSentry.length > 0) {
    lines.push(
      "",
      "Already using Sentry:",
      ...withSentry.map(
        (app) => `  ${app.path || "."}: ${app.sentrySdks.join(", ")}`,
      ),
    );
  }
  if (hidden > 0) {
    lines.push(
      "",
      muted(
        `${hidden} less likely candidate${hidden === 1 ? "" : "s"} not shown; --json lists them.`,
      ),
    );
  }
  return lines.join("\n");
}
