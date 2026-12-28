/**
 * Output schemas of the `sentry debug-files` commands.
 */

import {
  array,
  boolean,
  description,
  nullable,
  number,
  object,
  optional,
  picklist,
  pipe,
  string,
} from "valibot";

/** A described string field. */
const text = (about: string) => pipe(string(), description(about));

/** Organization and project, absent when `--no-upload` skips resolving them. */
const uploadTarget = {
  org: pipe(
    optional(string()),
    description("Organization slug; absent with --no-upload"),
  ),
  project: pipe(
    optional(string()),
    description("Project slug; absent with --no-upload"),
  ),
};

/** `debug-files bundle-jvm`. */
export const DebugFilesBundleJvmOutputSchema = object({
  outputPath: text("Path the source bundle was written to"),
  debugId: text("Debug ID of the bundle"),
  fileCount: pipe(number(), description("Source files in the bundle")),
  collisionCount: pipe(
    number(),
    description("Source files left out because another had the same path"),
  ),
});

/** `debug-files bundle-sources`. */
export const DebugFilesBundleSourcesOutputSchema = object({
  path: text("Debug information file read"),
  outputPath: pipe(
    nullable(string()),
    description("Path the bundle was written to, or null when none was"),
  ),
  debugId: pipe(
    nullable(string()),
    description("Debug ID of the bundled object, or null when there is none"),
  ),
  fileCount: pipe(number(), description("Source files in the bundle")),
});

/** One object of a debug information file. */
const DifObjectSchema = object({
  debugId: string(),
  codeId: nullable(string()),
  arch: string(),
  fileFormat: string(),
  kind: string(),
  hasSymbols: boolean(),
  hasDebugInfo: boolean(),
  hasUnwindInfo: boolean(),
  hasSources: boolean(),
});

/** `debug-files check`: the v4 fields, then the keys v3 wrote. */
export const DebugFilesCheckOutputSchema = object({
  path: text("File checked"),
  fileFormat: text("Container format"),
  objects: pipe(
    array(DifObjectSchema),
    description(
      "Each object: debugId, codeId, arch, fileFormat, kind, and which of symbols, debug info, unwind info and sources it has",
    ),
  ),
  usable: pipe(
    boolean(),
    description("Whether the file can be used for symbolication"),
  ),
  type: text("v3: the file type, fileFormat with Mach-O named dsym"),
  variants: pipe(
    array(
      object({
        debug_id: string(),
        code_id: nullable(string()),
        arch: string(),
      }),
    ),
    description("v3: each object's debug_id, code_id and arch"),
  ),
  features: text("v3: features of all objects, such as symtab, debug, or none"),
  is_usable: pipe(boolean(), description("v3: same as usable")),
  problem: pipe(
    nullable(string()),
    description("v3: why the file isn't usable, or null"),
  ),
});

/** `debug-files find`. */
export const DebugFilesFindOutputSchema = object({
  matches: pipe(
    array(object({ type: string(), id: string(), path: string() })),
    description("Files found: their type, debug ID and path"),
  ),
  missing: pipe(
    array(object({ id: string(), hint: string() })),
    description("Debug IDs not found, with a guess at their file type"),
  ),
});

/** `debug-files print-sources`. */
export const DebugFilesPrintSourcesOutputSchema = object({
  path: text("Debug information file read"),
  objects: pipe(
    array(
      object({
        debugId: string(),
        fileFormat: string(),
        hasDebugInfo: boolean(),
        enumerationError: nullable(string()),
        files: array(
          object({
            path: string(),
            resolved: boolean(),
            type: nullable(string()),
            url: nullable(string()),
            debugId: nullable(string()),
            sourceMappingUrl: nullable(string()),
            availableLocally: nullable(boolean()),
          }),
        ),
      }),
    ),
    description(
      "Each object and the source files it references, with whether each is embedded, linked or on disk",
    ),
  ),
});

/** `debug-files dart-symbol-map upload`. */
export const DebugFilesDartSymbolMapUploadOutputSchema = object({
  ...uploadTarget,
  path: text("Mapping file"),
  debugId: text("Debug ID the mapping belongs to"),
  uploaded: pipe(boolean(), description("Whether the file was uploaded")),
});

/** `debug-files proguard upload`. */
export const DebugFilesProguardUploadOutputSchema = object({
  ...uploadTarget,
  mappings: pipe(
    array(object({ path: string(), uuid: string() })),
    description("Each mapping file and its UUID"),
  ),
  filesUploaded: pipe(number(), description("Mapping files uploaded")),
});

/** `debug-files proguard uuid`. */
export const DebugFilesProguardUuidOutputSchema = object({
  path: text("Mapping file"),
  uuid: text("UUID of the mapping file"),
});

/** `debug-files upload`. */
export const DebugFilesUploadOutputSchema = object({
  ...uploadTarget,
  uploaded: pipe(
    boolean(),
    description("Whether files were uploaded; false with --no-upload"),
  ),
  files: pipe(
    array(
      object({
        name: string(),
        debugId: optional(string()),
        state: optional(
          picklist(["not_found", "created", "assembling", "ok", "error"]),
        ),
        detail: optional(nullable(string())),
      }),
    ),
    description(
      "Each file: its name, debug ID, assembly state on the server, and the server's detail",
    ),
  ),
  filesUploaded: pipe(number(), description("Files uploaded")),
});

/** `debug-files wasm split`. */
export const DebugFilesWasmSplitOutputSchema = object({
  buildId: text("Build ID of the module, lowercase hex"),
  input: text("Module read"),
  output: pipe(
    optional(string()),
    description(
      "Where the deployable module was written; absent when unchanged",
    ),
  ),
  debugOutput: pipe(
    optional(string()),
    description(
      "Where the debug companion was written, when one was asked for",
    ),
  ),
});
