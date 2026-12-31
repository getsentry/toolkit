/**
 * sentry debug-file check <path>
 *
 * Inspect a debug information file (Mach-O/dSYM, ELF, PE/PDB, Portable PDB,
 * WASM, Breakpad, SourceBundle, WebAssembly source map) and print its debug id,
 * code id, architecture, kind, and feature flags.
 *
 * Local-only — no API calls. Parsing is done in-process via the bundled
 * `symbolic` WASM module (see `src/lib/dif/`).
 *
 * Exits non-zero if the file is not usable for symbolication (no debug id or
 * no useful features), mirroring the legacy `sentry-cli difutil check`.
 */

import type { SentryContext } from "../../context.js";
import { DebugFilesCheckOutputSchema } from "../../generated/output-schemas/debug-files.js";
import { buildCommand } from "../../lib/command.js";
import {
  type DifArchiveInfo,
  type DifObjectInfo,
  parseDebugFile,
} from "../../lib/dif/index.js";
import { normalizeDebugId } from "../../lib/dif/scan.js";
import { parseFilePath } from "../../lib/completion-target.js";
import { ValidationError } from "../../lib/errors.js";
import {
  colorTag,
  mdKvTable,
  renderMarkdown,
} from "../../lib/formatters/markdown.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { readDebugFile } from "./read-file.js";
import { sentry } from "../../lib/app-identity.js";

const usageHint = () => sentry`debug-file check <path>`;

type DifFeatures = Pick<
  DifObjectInfo,
  "hasSymbols" | "hasDebugInfo" | "hasUnwindInfo" | "hasSources"
>;

/**
 * The keys `sentry-cli` v3 printed for `debug-file check --json`, kept next
 * to the v4 keys so scripts written for either keep working.
 */
type V3CheckFields = {
  /** v3's file type: `fileFormat`, with Mach-O named `dsym`. */
  type: string;
  variants: { debug_id: string; code_id: string | null; arch: string }[];
  /** Features of all objects, such as `symtab, debug`, or `none`. */
  features: string;
  is_usable: boolean;
  /** Why the file is not usable, or `null` when it is. */
  problem: string | null;
};

/** Structured result for the check command. */
type DebugFilesCheckResult = DifArchiveInfo &
  V3CheckFields & {
    /** Path to the inspected file. */
    path: string;
    /** Whether the file is usable for symbolication (has ids + features). */
    usable: boolean;
  };

/** Names of the enabled feature flags, in v3's order. */
function featureNames(o: DifFeatures): string[] {
  const features: string[] = [];
  if (o.hasSymbols) {
    features.push("symtab");
  }
  if (o.hasDebugInfo) {
    features.push("debug");
  }
  if (o.hasUnwindInfo) {
    features.push("unwind");
  }
  if (o.hasSources) {
    features.push("sources");
  }
  return features;
}

/** Human-readable list of the enabled feature flags for an object. */
function featureList(o: DifFeatures): string {
  const features = featureNames(o);
  return features.length > 0 ? features.join(", ") : colorTag("muted", "none");
}

/** Format human-readable output for the check command. */
function formatCheckResult(data: DebugFilesCheckResult): string {
  const sections: string[] = [];

  for (const o of data.objects) {
    const rows: [string, string][] = [
      ["Debug ID", o.debugId || colorTag("muted", "none")],
      ["Code ID", o.codeId ?? colorTag("muted", "none")],
      ["Arch", o.arch],
      ["Format", o.fileFormat],
      ["Kind", o.kind],
      ["Features", featureList(o)],
    ];
    sections.push(renderMarkdown(mdKvTable(rows)));
  }

  let out = sections.join("\n");
  if (!data.usable) {
    const reason =
      data.fileFormat === WASM_SOURCE_MAP_FORMAT
        ? data.problem
        : "missing debug id or features";
    out += `\n${renderMarkdown(
      colorTag(
        "warning",
        `This file is not usable for symbolication (${reason}).`,
      ),
    )}`;
  }
  return out;
}

/**
 * Nil debug id (hyphenated UUID form). A debug id starting with this means the
 * object carries no real identifier. PE/PDB ids may append an `-<age>` suffix,
 * so we match on prefix.
 */
const NIL_DEBUG_ID_PREFIX = "00000000-0000-0000-0000-000000000000";

/** Whether an object carries a usable identifier (non-nil debug id or code id). */
function hasId(o: DifArchiveInfo["objects"][number]): boolean {
  const hasDebugId =
    o.debugId.length > 0 && !o.debugId.startsWith(NIL_DEBUG_ID_PREFIX);
  const hasCodeId = o.codeId !== null && o.codeId.length > 0;
  return hasDebugId || hasCodeId;
}

/** Whether an object carries any useful feature. */
function hasFeature(o: DifArchiveInfo["objects"][number]): boolean {
  return o.hasSymbols || o.hasDebugInfo || o.hasUnwindInfo || o.hasSources;
}

/**
 * Determine whether a parsed archive is usable for symbolication: at least one
 * object must have an identifier AND at least one useful feature. Mirrors the
 * legacy `difutil check` `is_usable()` semantics.
 */
function isUsable(archive: DifArchiveInfo): boolean {
  return archive.objects.some((o) => hasId(o) && hasFeature(o));
}

/** The `fileFormat` Sentry stores a WebAssembly source map as. */
const WASM_SOURCE_MAP_FORMAT = "wasmsourcemap";

/** A WebAssembly source map read as one debug object, and why Sentry would reject it. */
type WasmSourceMapCheck = { archive: DifArchiveInfo; problem: string | null };

/**
 * Read the content of a `.wasm.map` as a WebAssembly source map, or return
 * `null` when it isn't one: a JSON object with a `version` and `mappings` or
 * `sections`.
 *
 * Usable means Sentry accepts the upload: a version 3 map, not an index map,
 * with mappings. A missing `debugId` is fine, because the upload commands
 * write the module's id into the map they send.
 */
function checkWasmSourceMap(content: Buffer): WasmSourceMapCheck | null {
  let json: unknown;
  // oxlint-disable-next-line sentry-cli/no-silent-catch -- not JSON is the answer: the caller reports an unrecognized file
  try {
    json = JSON.parse(content.toString("utf-8"));
  } catch {
    return null;
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    return null;
  }
  const map = json as Record<string, unknown>;
  if (!("version" in map && ("mappings" in map || "sections" in map))) {
    return null;
  }
  let problem: string | null = null;
  if (map["version"] !== 3) {
    problem = `source map version ${String(map["version"])}; Sentry accepts version 3`;
  } else if ("sections" in map) {
    problem = "index map (with sections); Sentry accepts regular source maps";
  } else if (typeof map["mappings"] !== "string" || map["mappings"] === "") {
    problem = "the source map has no mappings";
  }
  const id = map["debugId"] ?? map["debug_id"];
  return {
    archive: {
      fileFormat: WASM_SOURCE_MAP_FORMAT,
      objects: [
        {
          debugId: typeof id === "string" ? normalizeDebugId(id) : "",
          codeId: null,
          arch: "wasm32",
          fileFormat: WASM_SOURCE_MAP_FORMAT,
          kind: "dbg",
          hasSymbols: false,
          hasDebugInfo: problem === null,
          hasUnwindInfo: false,
          // Sentry doesn't read `sourcesContent`, so it adds no source context.
          hasSources: false,
        },
      ],
    },
    problem,
  };
}

/** Build the v3 keys of the check result, as v3's `DifFile` serialized them, except `note`. */
function v3CheckFields(
  archive: DifArchiveInfo,
  usable: boolean,
  mapProblem?: string | null,
): V3CheckFields {
  const { objects } = archive;
  const features = featureNames({
    hasSymbols: objects.some((o) => o.hasSymbols),
    hasDebugInfo: objects.some((o) => o.hasDebugInfo),
    hasUnwindInfo: objects.some((o) => o.hasUnwindInfo),
    hasSources: objects.some((o) => o.hasSources),
  });
  let problem: string | null = mapProblem ?? null;
  if (!usable && problem === null) {
    problem = objects.some(hasId)
      ? "missing debug or unwind information"
      : "missing debug identifier, likely stripped";
  }
  return {
    type: archive.fileFormat === "macho" ? "dsym" : archive.fileFormat,
    variants: objects.map((o) => ({
      debug_id: o.debugId,
      code_id: o.codeId,
      arch: o.arch,
    })),
    features: features.length > 0 ? features.join(", ") : "none",
    is_usable: usable,
    problem,
  };
}

export const checkCommand = buildCommand({
  // Local-only: parses the file in-process, no API calls.
  auth: false,
  docs: {
    brief: "Inspect a debug information file",
    fullDescription:
      "Inspect a debug information file and print its debug id, code id, " +
      "architecture, kind, and feature flags. Supports Mach-O/dSYM, ELF, " +
      "PE/PDB, Portable PDB, WebAssembly, Breakpad, source bundles, and " +
      "WebAssembly source maps (.wasm.map).\n\n" +
      "The format is auto-detected. This command is local-only and makes no " +
      "network requests.\n\n" +
      "Exits non-zero if the file is not usable for symbolication.",
    examples: [
      {
        description:
          "Inspect a debug information file (auto-detects the format)",
        run: "debug-file check ./libexample.so",
      },
      {
        description: "Inspect the DWARF file inside a dSYM",
        run: "debug-file check MyApp.dSYM/Contents/Resources/DWARF/MyApp",
      },
      {
        description: "Output the report as JSON",
        run: "debug-file check ./app.pdb --json",
      },
    ],
  },
  output: {
    human: formatCheckResult,
    schema: DebugFilesCheckOutputSchema,
  },
  parameters: {
    positional: {
      kind: "tuple",
      parameters: [
        {
          brief: "Path to the debug information file",
          parse: parseFilePath,
          placeholder: "path",
        },
      ],
    },
    flags: {},
  },
  async *func(
    this: SentryContext,
    _flags: Record<string, never>,
    path: string,
  ) {
    const content = await readDebugFile(path);

    let archive: DifArchiveInfo;
    let usable: boolean;
    let mapProblem: string | null | undefined;
    try {
      archive = parseDebugFile(new Uint8Array(content));
      usable = isUsable(archive);
    } catch (err) {
      // symbolic doesn't read source maps; Sentry stores WebAssembly ones as
      // debug files. The name tells them apart from JavaScript maps.
      const map = path.toLowerCase().endsWith(".wasm.map")
        ? checkWasmSourceMap(content)
        : null;
      if (!map) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new ValidationError(
          `'${path}' is not a recognized debug information file: ${msg}`,
          "path",
        );
      }
      archive = map.archive;
      mapProblem = map.problem;
      usable = map.problem === null;
    }

    yield new CommandOutput({
      path,
      fileFormat: archive.fileFormat,
      objects: archive.objects,
      usable,
      ...v3CheckFields(archive, usable, mapProblem),
    });

    if (!usable) {
      // this.process === the global process in production (see buildContext);
      // using it here keeps the exit-code observable in tests.
      this.process.exitCode = 1;
      return {
        hint: `No usable debug information found. Try: ${usageHint()}`,
      };
    }
    return;
  },
});
