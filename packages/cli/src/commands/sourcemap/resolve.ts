/**
 * sentry sourcemap resolve <dir>
 *
 * Read-only diagnostic that reports how each JavaScript file's sourcemap
 * resolves (convention, external `sourceMappingURL`, inline `data:` URL, or
 * none) and whether a Sentry debug ID has been injected. Mirrors the legacy
 * `sentry-cli sourcemaps resolve` command without mutating any files.
 */

import { tableCell } from "@sentry/toolkit-core/markdown";
import { relative, resolve as resolvePath } from "node:path";
import type { SentryContext } from "../../context.js";
import { SourcemapResolveOutputSchema } from "../../generated/output-schemas/sourcemap.js";
import type { SourcemapResolveOutputSchema as SourcemapResolveOutputSchemaSource } from "../../output-schemas/sourcemap.js";
import type { InferOutput } from "valibot";
import { sentry } from "../../lib/app-identity.js";
import { buildCommand } from "../../lib/command.js";
import { parseDirectoryPath } from "../../lib/completion-target.js";
import {
  colorTag,
  mdKvTable,
  renderMarkdown,
} from "../../lib/formatters/markdown.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import {
  EXT_FLAG,
  IGNORE_FILE_FLAG,
  IGNORE_FLAG,
  splitListFlag,
} from "../../lib/upload-flags.js";
import {
  assertDirectoryReadable,
  buildIgnoreMatcher,
  resolveDirectorySourcemaps,
} from "../../lib/sourcemap/inject.js";

/** Per-file resolution entry for the command output. Uses relative paths only. */
type ResolveFileEntry = {
  /** JS path relative to the scanned directory. */
  path: string;
  /** Companion sourcemap path relative to the scanned directory, if any. */
  mapPath?: string | undefined;
  /** Raw `sourceMappingURL` directive value, if any. */
  sourceMappingUrl?: string | undefined;
  /** True when the sourceMappingURL is an inline data: URL. */
  inline: boolean;
  /** True when the sourceMappingURL is a remote http(s) reference. */
  remote: boolean;
  /** The embedded `//# debugId=<uuid>` value, if any. */
  debugId?: string | undefined;
};

/** Result type for the resolve command output. */
type ResolveCommandResult = InferOutput<
  typeof SourcemapResolveOutputSchemaSource
>;

/**
 * Describe how the sourcemap resolved, for the human table's "Source map"
 * column.
 */
function describeMapStatus(file: ResolveFileEntry): string {
  if (file.mapPath) {
    return tableCell(file.mapPath);
  }
  if (file.inline) {
    return colorTag("muted", "inline (data: URL)");
  }
  if (file.remote) {
    return colorTag("muted", "remote URL");
  }
  return colorTag("red", "not found");
}

/** True when a file has any kind of sourcemap (companion, inline, or remote). */
function hasSourcemap(file: ResolveFileEntry): boolean {
  return !!file.mapPath || file.inline || file.remote;
}

/** Format human-readable output for resolve results. */
function formatResolveResult(data: ResolveCommandResult): string {
  const lines: string[] = [];
  lines.push(
    mdKvTable([
      ["JS files", String(data.total)],
      ["With sourcemap", String(data.resolved)],
      ["With debug ID", String(data.withDebugId)],
    ]),
  );

  if (data.files.length > 0) {
    lines.push("");
    lines.push("| File | Source map | Debug ID |");
    lines.push("| --- | --- | --- |");
    for (const file of data.files) {
      const debugId = file.debugId
        ? tableCell(file.debugId)
        : colorTag("muted", "—");
      lines.push(
        `| ${tableCell(file.path)} | ${describeMapStatus(file)} | ${debugId} |`,
      );
    }
  }

  return renderMarkdown(lines.join("\n"));
}

export const resolveCommand = buildCommand({
  docs: {
    brief: "Resolve and report sourcemap linkage for JavaScript files",
    fullDescription:
      "Read-only diagnostic that scans a directory for .js/.mjs/.cjs files " +
      "and reports, for each file, how its sourcemap resolves (companion " +
      ".map file, external sourceMappingURL directive, inline data: URL, or " +
      "none) and whether a Sentry debug ID has been injected.\n\n" +
      "This command never modifies files. Use it to debug why " +
      "`sentry sourcemap upload` may not find the expected sourcemaps.",
    examples: [
      {
        description:
          "Report how each JS file's sourcemap resolves and whether a debug ID is injected",
        run: "sourcemap resolve ./dist",
      },
      {
        description: "Output as JSON",
        run: "sourcemap resolve ./dist --json",
      },
      {
        description: "Only scan some extensions",
        run: "sourcemap resolve ./build --ext .js,.mjs",
      },
    ],
  },
  // Purely local file operation — no Sentry API calls, no auth needed.
  auth: false,
  output: {
    human: formatResolveResult,
    schema: SourcemapResolveOutputSchema,
  },
  parameters: {
    positional: {
      kind: "tuple",
      parameters: [
        {
          brief: "Directory to scan for JS files",
          parse: parseDirectoryPath,
          placeholder: "directory",
        },
      ],
    },
    flags: {
      ext: EXT_FLAG,
      ignore: IGNORE_FLAG,
      "ignore-file": IGNORE_FILE_FLAG,
    },
  },
  async *func(
    this: SentryContext,
    flags: {
      ext?: readonly string[];
      ignore?: readonly string[];
      "ignore-file"?: string[];
    },
    dir: string,
  ) {
    await assertDirectoryReadable(dir);

    const extensions = splitListFlag(flags.ext);
    const extSet = extensions
      ? new Set(extensions.map((e) => (e.startsWith(".") ? e : `.${e}`)))
      : undefined;

    const ignorePatterns = splitListFlag(flags.ignore);
    const ignoreMatcher = await buildIgnoreMatcher(
      ignorePatterns,
      flags["ignore-file"],
    );

    const resolutions = await resolveDirectorySourcemaps(
      dir,
      extSet,
      ignoreMatcher,
    );

    const absDir = resolvePath(dir);
    const files: ResolveFileEntry[] = resolutions.map((r) => ({
      path: relative(absDir, r.jsPath) || r.jsPath,
      mapPath: r.mapPath ? relative(absDir, r.mapPath) : undefined,
      sourceMappingUrl: r.sourceMappingUrl,
      inline: r.inline,
      remote: r.remote,
      debugId: r.debugId,
    }));

    // Single pass over files to tally both counters, avoiding two full filters.
    let resolved = 0;
    let withDebugId = 0;
    for (const file of files) {
      if (hasSourcemap(file)) {
        resolved += 1;
      }
      if (file.debugId) {
        withDebugId += 1;
      }
    }

    yield new CommandOutput({
      total: files.length,
      resolved,
      withDebugId,
      files,
    });

    if (files.length === 0) {
      return { hint: "No JavaScript files found in this directory." };
    }
    if (withDebugId < files.length) {
      return {
        hint: `Run \`${sentry`sourcemap inject`}\` to add debug IDs to files missing them.`,
      };
    }
    return {};
  },
});
