/**
 * sentry sourcemap inject <dir>
 *
 * Scan a directory for JavaScript files and their companion sourcemaps,
 * then inject Sentry debug IDs for reliable sourcemap resolution.
 */

import type { SentryContext } from "../../context.js";
import { SourcemapInjectOutputSchema } from "../../generated/output-schemas/sourcemap.js";
import type { SourcemapInjectOutputSchema as SourcemapInjectOutputSchemaSource } from "../../output-schemas/sourcemap.js";
import type { InferOutput } from "valibot";
import { omitUndefined } from "../../lib/omit-undefined.js";
import { sentry } from "../../lib/app-identity.js";
import { buildCommand } from "../../lib/command.js";
import { parseDirectoryPath } from "../../lib/completion-target.js";
import {
  colorTag,
  mdKvTable,
  renderMarkdown,
} from "../../lib/formatters/markdown.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import type { InjectSkipReason } from "../../lib/sourcemap/debug-id.js";
import {
  EXT_FLAG,
  IGNORE_FILE_FLAG,
  IGNORE_FLAG,
  splitListFlag,
} from "../../lib/upload-flags.js";
import {
  assertDirectoryReadable,
  buildEmptyDiscoveryError,
  buildIgnoreMatcher,
  diagnoseEmptyDiscovery,
  discoverFilePairs,
  injectDirectory,
  type InjectResult,
} from "../../lib/sourcemap/inject.js";
import {
  discoverWasmModules,
  ensureWasmBuildIds,
} from "../../lib/sourcemap/wasm.js";

/** Result type for the inject command output. */
type InjectCommandResult = InferOutput<
  typeof SourcemapInjectOutputSchemaSource
>;

/**
 * The fields of an injection result the command reports. The rest (the
 * decoded inline map, the rewritten map's bytes) is for `sourcemap upload`.
 */
function reportedFile({
  jsPath,
  mapPath,
  injected,
  debugId,
  skipReason,
}: InjectResult): InjectCommandResult["files"][number] {
  return omitUndefined({ jsPath, mapPath, injected, debugId, skipReason });
}

/** Human-readable text for each {@link InjectSkipReason}. */
const SKIP_REASONS: Record<InjectSkipReason, string> = {
  hermes_bytecode: "Hermes bytecode without a debug ID",
};

/** Format human-readable output for inject results. */
function formatInjectResult(data: InjectCommandResult): string {
  const lines: string[] = [];
  lines.push(
    mdKvTable([
      ["Files modified", String(data.modified)],
      ["Files skipped", String(data.skipped)],
    ]),
  );

  if (data.files.length > 0) {
    lines.push("");
    for (const file of data.files) {
      const status = file.injected ? "✓" : "–";
      const detail = file.skipReason
        ? `skipped: ${SKIP_REASONS[file.skipReason]}`
        : file.debugId;
      lines.push(`${status} ${file.jsPath} → ${colorTag("muted", detail)}`);
    }
  }

  if (data.wasm.length > 0) {
    lines.push("");
    for (const module of data.wasm) {
      if (module.skipped) {
        lines.push(
          `✗ ${module.path} → ${colorTag("muted", `skipped: ${module.skipped}`)}`,
        );
        continue;
      }
      const status = module.stamped ? "✓" : "–";
      const note = module.stamped ? "build id added" : "has a build id";
      lines.push(`${status} ${module.path} → ${colorTag("muted", note)}`);
    }
  }

  return renderMarkdown(lines.join("\n"));
}

export const injectCommand = buildCommand({
  docs: {
    brief: "Inject debug IDs into JavaScript files and sourcemaps",
    fullDescription:
      "Scans a directory for .js/.mjs/.cjs files and their companion .map files, " +
      "then injects Sentry debug IDs for reliable sourcemap resolution.\n\n" +
      "Existing debug IDs are preserved; missing runtime registration snippets are added.\n" +
      "Files that already register their debug ID at runtime are left unchanged.\n" +
      "Hermes bytecode bundles are never modified; one without a debug ID is " +
      "skipped. The Sentry React Native Metro plugin adds the debug ID before " +
      "Hermes compiles the bundle.\n\n" +
      "WebAssembly modules with a source map next to them (app.wasm + " +
      "app.wasm.map) get a build id when they have none, so Sentry can match " +
      "their frames to the files sentry sourcemap upload sends. Run it " +
      "before deploying the module.\n\n" +
      "Exits with an error if zero JS + sourcemap pairs and no WebAssembly " +
      "module with a source map are discovered " +
      "(typical cause: bundler not emitting .map files). Pass " +
      "--allow-empty to suppress this check for directories that may " +
      "legitimately be empty.",
    examples: [
      {
        description: "Inject debug IDs into all JS files in dist/",
        run: "sourcemap inject ./dist",
      },
      {
        description: "Preview changes without writing",
        run: "sourcemap inject ./dist --dry-run",
      },
      {
        description: "Only process specific extensions",
        run: "sourcemap inject ./build --ext .js,.mjs",
      },
      {
        description: "Allow a directory with no sourcemaps",
        run: "sourcemap inject ./maybe-empty --allow-empty",
      },
    ],
  },
  // Purely local file operation — no Sentry API calls, no auth needed.
  auth: false,
  output: {
    human: formatInjectResult,
    schema: SourcemapInjectOutputSchema,
  },
  parameters: {
    positional: {
      kind: "tuple",
      parameters: [
        {
          brief: "Directory to scan for JS + sourcemap pairs",
          parse: parseDirectoryPath,
          placeholder: "directory",
        },
      ],
    },
    flags: {
      ext: EXT_FLAG,
      ignore: IGNORE_FLAG,
      "ignore-file": IGNORE_FILE_FLAG,
      "dry-run": {
        kind: "boolean",
        brief: "Show what would be modified without writing",
        optional: true,
        default: false,
      },
      "allow-empty": {
        kind: "boolean",
        brief:
          "Exit successfully when no JS + sourcemap pairs are found " +
          "(default: error out to catch silent build misconfigurations)",
        optional: true,
        default: false,
      },
    },
  },
  async *func(
    this: SentryContext,
    flags: {
      ext?: readonly string[];
      ignore?: readonly string[];
      "ignore-file"?: string[];
      "dry-run"?: boolean;
      "allow-empty"?: boolean;
    },
    dir: string,
  ) {
    // Discover pairs read-only first so we don't error after partially
    // mutating files. Zero *discovered* pairs (distinct from zero
    // *injected* — the idempotent re-run case) almost always means a
    // missing-.map bundler misconfiguration; --allow-empty opts out.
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

    const pairs = await discoverFilePairs(dir, extSet, ignoreMatcher);
    const wasmModules = await discoverWasmModules(dir, { ignoreMatcher });
    if (
      pairs.length === 0 &&
      wasmModules.length === 0 &&
      !flags["allow-empty"]
    ) {
      const diag = await diagnoseEmptyDiscovery(dir, { extensions });
      throw buildEmptyDiscoveryError(dir, diag);
    }

    const results = await injectDirectory(dir, {
      extensions,
      ignoreMatcher,
      dryRun: flags["dry-run"],
    });

    const wasm = await ensureWasmBuildIds(wasmModules, {
      dryRun: flags["dry-run"],
    });

    const modified =
      results.filter((r) => r.injected).length +
      wasm.filter((w) => w.stamped).length;
    const skipped = results.length + wasm.length - modified;

    yield new CommandOutput({
      modified,
      skipped,
      files: results.map(reportedFile),
      wasm,
    });

    const hints: string[] = [];
    if (results.some((r) => r.skipReason === "hermes_bytecode")) {
      hints.push(
        "The CLI can't add a debug ID to Hermes bytecode. Configure the " +
          "Sentry React Native Metro plugin to add one before Hermes " +
          "compiles the bundle.",
      );
    }
    if (modified > 0) {
      hints.push(
        `Run \`${sentry`sourcemap upload`}\` to upload the injected files to Sentry`,
      );
    }
    return hints.length > 0 ? { hint: hints.join("\n") } : {};
  },
});
