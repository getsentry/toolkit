/**
 * sentry debug-files wasm split <input>
 *
 * Add a build id to a WebAssembly module, and optionally split its debug data
 * into a companion file.
 *
 * A drop-in replacement for Symbolicator's Rust `wasm-split` binary: same
 * flags, same behaviour, and the same stdout contract of a single lowercase hex
 * build id, so `BUILD_ID=$(sentry debug-files wasm split app.wasm)` keeps working for
 * anyone moving off the Rust tool.
 *
 * "Drop-in" is meant to cover which files are rejected too, not just what the
 * accepted ones turn into. The same modules go through and the same ones fail,
 * because the parser is calibrated against the Rust tool's own; see
 * `lib/wasm/binary.ts`.
 */

import { readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import type { SentryContext } from "../../../context.js";
import { DebugFilesWasmSplitOutputSchema } from "../../../generated/output-schemas/debug-files.js";
import type { DebugFilesWasmSplitOutputSchema as DebugFilesWasmSplitOutputSchemaSource } from "../../../output-schemas/debug-files.js";
import type { InferOutput } from "valibot";
import { sentry } from "../../../lib/app-identity.js";
import { buildCommand } from "../../../lib/command.js";
import {
  choiceParser,
  parseFilePath,
  parseText,
  parseUrl,
} from "../../../lib/completion-target.js";
import { ValidationError } from "../../../lib/errors.js";
import { CommandOutput } from "../../../lib/formatters/output.js";
import { formatBuildId, uuidToBytes } from "../../../lib/wasm/build-id.js";
import { splitWasm } from "../../../lib/wasm/split.js";

/** What `--strip` drops: DWARF debug info, the `name` section, or both. */
const STRIP_MODES = ["debug", "names", "all"] as const;
type StripMode = (typeof STRIP_MODES)[number];

/**
 * Parse a `--strip` value. A bare `--strip` means `debug`, as the Rust tool's
 * boolean `--strip` did.
 */
function parseStripMode(value: string): StripMode {
  const mode = value === "" ? "debug" : value;
  if (!(STRIP_MODES as readonly string[]).includes(mode)) {
    throw new ValidationError(
      `Invalid --strip value '${value}': use debug, names, or all.`,
      "strip",
    );
  }
  return mode as StripMode;
}

/** Flags accepted by `sentry debug-files wasm split`. */
type WasmSplitFlags = {
  out?: string;
  "debug-out"?: string;
  strip?: StripMode;
  "strip-names": boolean;
  "no-strip"?: boolean;
  quiet: boolean;
  json?: boolean;
  "build-id"?: string;
  "external-dwarf-url"?: string;
};

/** Structured result for the wasm-split command. */
type WasmSplitResult = InferOutput<
  typeof DebugFilesWasmSplitOutputSchemaSource
>;

export const wasmSplitCommand = buildCommand({
  docs: {
    brief: "Add build ids to WebAssembly modules and split out debug data",
    fullDescription:
      "Add a build id to a WebAssembly module and optionally split its debug " +
      "data into a companion file. Sentry matches a wasm stack frame to its " +
      "debug file by build id, so a module without one can never be " +
      "symbolicated.\n\n" +
      "An id the module already carries is reused; otherwise one is minted " +
      "and written into the module. The build id is printed to stdout as " +
      "lowercase hex and nothing else, so it can be captured in a shell " +
      "variable.\n\n" +
      "The debug companion is a complete copy of the module, captured before " +
      "stripping. DWARF offsets are relative to the code section, so a " +
      "companion missing it cannot be symbolicated.\n\n" +
      "`--strip` drops debug info; `--strip=names` drops symbol names and " +
      "`--strip=all` drops both. Attach the value with `=`: `--strip names` " +
      "reads `names` as the input file.\n\n" +
      "This is a drop-in replacement for Symbolicator's `wasm-split` binary.",
    examples: [
      {
        description: "Add a build ID to a module in place and print it",
        run: "debug-files wasm split app.wasm",
      },
      {
        description: "Capture the build ID for a later upload",
        run: {
          prefix: "BUILD_ID=$(",
          args: "debug-files wasm split app.wasm",
          suffix: ")",
        },
      },
      {
        description:
          "Split debug data into a companion and ship a stripped binary",
        run: "debug-files wasm split app.wasm --debug-out app.debug.wasm --strip",
      },
      {
        description: "Also drop function names from the shipped binary",
        run: "debug-files wasm split app.wasm -d app.debug.wasm --strip=all",
      },
      {
        description: "Point browsers at a companion served from a CDN",
        run: "debug-files wasm split app.wasm -o dist/app.wasm -d dist/app.debug.wasm --strip --external-dwarf-url https://cdn.example.com/debug/app.debug.wasm",
      },
    ],
  },
  // Purely local file operation — no Sentry API calls, no auth needed.
  auth: false,
  output: {
    // Print only the bare build id, matching the Rust binary's stdout.
    human: (data: WasmSplitResult) => data.buildId,
    jsonExclude: [],
    schema: DebugFilesWasmSplitOutputSchema,
  },
  parameters: {
    positional: {
      kind: "tuple",
      parameters: [
        {
          brief: "Path to the wasm file",
          parse: parseFilePath,
          placeholder: "input",
        },
      ],
    },
    flags: {
      out: {
        kind: "parsed",
        parse: parseFilePath,
        brief: "Path to the output wasm file (default: modify input in place)",
        optional: true,
      },
      "debug-out": {
        kind: "parsed",
        parse: parseFilePath,
        brief:
          "Path to the output debug wasm file (default: debug data stays in the input)",
        optional: true,
      },
      strip: {
        kind: "parsed",
        parse: choiceParser(STRIP_MODES, parseStripMode),
        placeholder: "debug|names|all",
        brief: "Strip debug info (default), symbol names, or all from the file",
        optional: true,
        inlineOnly: true,
      },
      "no-strip": {
        kind: "boolean",
        brief: "Keep debug info and symbol names in the file (the default)",
        default: false,
        optional: true,
      },
      // Symbolicator's wasm-split spelling of --strip=names.
      "strip-names": {
        kind: "boolean",
        brief: "Strip the file of symbol names (same as --strip=names)",
        default: false,
        optional: true,
        hidden: true as const,
      },
      quiet: {
        kind: "boolean",
        brief: "Do not print the build id",
        default: false,
        optional: true,
      },
      "build-id": {
        kind: "parsed",
        parse: parseText,
        brief: "Explicit build id to use, as a UUID",
        optional: true,
      },
      "external-dwarf-url": {
        kind: "parsed",
        parse: parseUrl,
        brief: "URL for browsers to fetch the separate DWARF debug symbol file",
        optional: true,
      },
    },
    aliases: {
      o: "out",
      d: "debug-out",
      q: "quiet",
    },
  },
  async *func(this: SentryContext, flags: WasmSplitFlags, input: string) {
    if (!input.trim()) {
      throw new ValidationError(
        `Wasm file path is required: ${sentry`debug-files wasm split <input>`}`,
        "input",
      );
    }

    if (flags.quiet && flags.json) {
      throw new ValidationError("--quiet cannot be used with --json.", "quiet");
    }

    if (flags["no-strip"] && (flags.strip || flags["strip-names"])) {
      throw new ValidationError(
        "--strip and --no-strip cannot be used together.",
        "strip",
      );
    }

    const explicitBuildId = parseExplicitBuildId(flags["build-id"]);
    const debugOut = flags["debug-out"];

    const result = splitWasm(await readWasmModule(input), {
      ...(explicitBuildId ? { buildId: explicitBuildId } : {}),
      companion: debugOut !== undefined,
      strip: flags.strip === "debug" || flags.strip === "all",
      stripNames:
        flags["strip-names"] ||
        flags.strip === "names" ||
        flags.strip === "all",
      ...resolveExternalDebugInfo(flags["external-dwarf-url"], debugOut),
    });

    // Before the main module, so a failure here never leaves a stripped binary
    // with no companion to symbolicate it.
    if (debugOut !== undefined && result.companion) {
      await writeFile(debugOut, result.companion);
    }

    const output = flags.out ?? input;
    if (result.moduleChanged) {
      await writeFile(output, result.module);
    }

    if (flags.quiet) {
      return {};
    }

    yield new CommandOutput({
      buildId: formatBuildId(result.buildId),
      input,
      ...(result.moduleChanged ? { output } : {}),
      ...(debugOut !== undefined ? { debugOutput: debugOut } : {}),
    });
    return {};
  },
});

/** Validate `--build-id`, which the Rust binary parses as a UUID. */
function parseExplicitBuildId(value: string | undefined): Uint8Array | null {
  if (value === undefined) {
    return null;
  }
  const bytes = uuidToBytes(value);
  if (!bytes) {
    throw new ValidationError(
      `Invalid --build-id '${value}': expected a UUID.`,
      "build-id",
    );
  }
  return bytes;
}

/**
 * Resolve the value of the `external_debug_info` section.
 *
 * `--external-dwarf-url` wins; otherwise the basename of `--debug-out` is a
 * reasonable default, because a bare filename resolves relative to the main
 * wasm file. Emscripten falls back the same way.
 */
function resolveExternalDebugInfo(
  url: string | undefined,
  debugOut: string | undefined,
): { externalDebugInfo?: string } {
  const resolved = url ?? (debugOut ? basename(debugOut) : undefined);
  return resolved ? { externalDebugInfo: resolved } : {};
}

/** Read a wasm module, turning the usual path mistakes into clear errors. */
async function readWasmModule(path: string): Promise<Uint8Array> {
  try {
    return await readFile(path);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      throw new ValidationError(`Wasm file '${path}' does not exist.`, "input");
    }
    if (code === "EISDIR") {
      throw new ValidationError(
        `Path '${path}' is a directory, not a wasm file.`,
        "input",
      );
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new ValidationError(
      `Cannot read wasm file '${path}': ${msg}`,
      "input",
    );
  }
}
