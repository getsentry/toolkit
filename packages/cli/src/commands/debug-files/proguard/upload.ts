/**
 * sentry debug-files proguard upload [<org>/<project>] <path>...
 *
 * Upload ProGuard/R8 mapping files to Sentry using the DIF
 * chunk-upload protocol. Each mapping file is bundled as
 * `proguard/<uuid>.txt` where UUID is derived from the file content.
 * The target is an optional first argument (`upload-target.ts`); without it,
 * org/project are resolved via the standard cascade (env vars, config
 * defaults, DSN auto-detection).
 */

import { readFile } from "node:fs/promises";
import type { SentryContext } from "../../../context.js";
import type { ProguardMapping } from "../../../lib/api/proguard.js";
import { uploadProguardMappings } from "../../../lib/api/proguard.js";
import { buildCommand } from "../../../lib/command.js";
import { parseFilePath, parseText } from "../../../lib/completion-target.js";
import { ContextError, ValidationError } from "../../../lib/errors.js";
import { mapBounded } from "../../../lib/fan-out.js";
import { mdKvTable, renderMarkdown } from "../../../lib/formatters/markdown.js";
import { CommandOutput } from "../../../lib/formatters/output.js";
import { logger } from "../../../lib/logger.js";
import {
  computeProguardUuid,
  writeProguardUuidsProperty,
} from "../../../lib/proguard.js";
import { CONCURRENCY_LIMIT } from "../../../lib/scan/constants.js";
import { sentry } from "../../../lib/app-identity.js";
import {
  type UploadArguments,
  uploadArguments,
  uploadTargetNote,
} from "../../../lib/upload-target.js";

const log = logger.withTag("proguard.upload");

// ── Types ───────────────────────────────────────────────────────────

/** Structured result for the proguard upload command. */
type ProguardUploadResult = {
  /** Organization slug. Omitted when --no-upload short-circuits before
   * org/project resolution. */
  org?: string;
  /** Project slug. Omitted in the same short-circuit case. */
  project?: string;
  /** Per-file upload results. */
  mappings: Array<{
    /** Path to the mapping file. */
    path: string;
    /** Mapping UUID (computed or forced). */
    uuid: string;
  }>;
  /** Number of mapping files uploaded. */
  filesUploaded: number;
};

// ── Formatter ───────────────────────────────────────────────────────

const usageHint = () =>
  sentry`debug-files proguard upload [<org>/<project>] <path>...`;

/** Format human-readable output for upload results. */
function formatUploadResult(data: ProguardUploadResult): string {
  const rows: [string, string][] = [];
  if (data.org) {
    rows.push(["Organization", data.org]);
  }
  if (data.project) {
    rows.push(["Project", data.project]);
  }
  rows.push(["Files uploaded", String(data.filesUploaded)]);
  for (const m of data.mappings) {
    rows.push(["UUID", `${m.uuid}  (${m.path})`]);
  }
  return renderMarkdown(mdKvTable(rows));
}

// ── Helpers ─────────────────────────────────────────────────────────

/** UUID format: 8-4-4-4-12 hex with hyphens. */
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Validate that a user-provided UUID string is well-formed.
 *
 * @param uuid - The UUID string to validate
 * @throws {ValidationError} If the UUID is malformed
 */
function validateUuidFormat(uuid: string): void {
  if (!UUID_RE.test(uuid)) {
    throw new ValidationError(
      `Invalid UUID format: '${uuid}'. Expected format: xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`,
      "uuid",
    );
  }
}

/**
 * Read a mapping file from disk with descriptive error handling.
 *
 * @param path - Path to the mapping file
 * @returns File content as a Buffer
 * @throws {ValidationError} On ENOENT, EISDIR, or other read failures
 */
async function readMappingFile(path: string): Promise<Buffer<ArrayBuffer>> {
  let content: Buffer<ArrayBuffer>;
  try {
    content = await readFile(path);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      throw new ValidationError(
        `ProGuard mapping file '${path}' does not exist.`,
        "path",
      );
    }
    if (code === "EISDIR") {
      throw new ValidationError(
        `Path '${path}' is a directory, not a ProGuard mapping file.`,
        "path",
      );
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new ValidationError(
      `Cannot read ProGuard mapping file '${path}': ${msg}`,
      "path",
    );
  }
  if (content.length === 0) {
    throw new ValidationError(
      `ProGuard mapping file '${path}' is empty.`,
      "path",
    );
  }
  return content;
}

/**
 * Deduplicate mappings with identical content (same UUID = same content).
 * Logs a warning for each skipped duplicate.
 */
function deduplicateMappings(mappings: ProguardMapping[]): ProguardMapping[] {
  const seen = new Map<string, string>();
  const unique: ProguardMapping[] = [];
  for (const m of mappings) {
    const existing = seen.get(m.uuid);
    if (existing) {
      log.warn(
        `Skipping '${m.path}': identical content as '${existing}' (UUID ${m.uuid})`,
      );
      continue;
    }
    seen.set(m.uuid, m.path);
    unique.push(m);
  }
  return unique;
}

// ── Command ─────────────────────────────────────────────────────────

export const uploadCommand = buildCommand({
  // Auth is not required for --no-upload (dry-run mode).
  // The upload path resolves the target, which triggers auth.
  auth: false,
  docs: {
    brief: "Upload ProGuard/R8 mapping files to Sentry",
    fullDescription:
      "Upload one or more ProGuard/R8 mapping files to Sentry using " +
      "the chunk-upload protocol. Each mapping is identified by a " +
      "deterministic UUID derived from its content.\n\n" +
      "Pass the target as the first argument, <org>/<project> or <project>. " +
      "A first argument that is an existing file or directory is always a " +
      "path. Without a target, org/project are auto-detected from env vars, " +
      "config defaults, or a DSN.",
    examples: [
      {
        description: "Upload a ProGuard/R8 mapping file",
        run: "debug-files proguard upload ./app/build/outputs/mapping/release/mapping.txt",
      },
      {
        description: "Upload multiple mapping files",
        run: "debug-files proguard upload mapping-release.txt mapping-debug.txt",
      },
      {
        description: "Upload to a given org and project",
        run: "debug-files proguard upload my-org/my-project mapping.txt",
      },
      {
        description: "Validate without uploading",
        run: "debug-files proguard upload mapping.txt --no-upload",
      },
      {
        description: "Fail if no mapping files are found (useful in CI)",
        run: "debug-files proguard upload ./mapping/ --require-one",
      },
      {
        description: "Upload with an explicit UUID",
        run: "debug-files proguard upload mapping.txt --uuid 5db7294d-87fc-5726-a5c0-4a90679657a5",
      },
    ],
  },
  output: {
    human: formatUploadResult,
  },
  parameters: {
    positional: uploadArguments({
      brief: "[<org>/<project>] <mapping file>...",
      usageHint,
    }),
    flags: {
      uuid: {
        kind: "parsed",
        parse: parseText,
        brief:
          "Force a specific UUID instead of computing from file content " +
          "(only valid with a single file)",
        optional: true,
      },
      "no-upload": {
        kind: "boolean",
        brief: "Compute and print UUIDs without uploading (dry-run)",
        optional: true,
        default: false,
      },
      "require-one": {
        kind: "boolean",
        brief: "Require at least one mapping file (error if none provided)",
        optional: true,
        default: false,
      },
      "write-properties": {
        kind: "parsed",
        parse: parseFilePath,
        brief:
          "Write the mapping UUIDs to this Java properties file as io.sentry.ProguardUuids",
        optional: true,
      },
    },
    aliases: { u: "uuid" },
  },
  async *func(
    this: SentryContext,
    flags: {
      uuid?: string;
      "no-upload"?: boolean;
      "require-one"?: boolean;
      "write-properties"?: string;
    },
    args: UploadArguments,
  ) {
    const { paths } = args.parsed;
    // 1. Validate at least one path is provided
    if (paths.length === 0) {
      if (flags["require-one"]) {
        throw new ValidationError(
          "No mapping files provided (--require-one is set)",
          "path",
        );
      }
      throw new ContextError(
        "Mapping file path(s)",
        usageHint(),
        [],
        uploadTargetNote(args.parsed),
      );
    }

    // 2. Validate --uuid with multiple files is ambiguous
    if (flags.uuid && paths.length > 1) {
      throw new ValidationError(
        "--uuid cannot be used with multiple files (each file needs a unique UUID)",
        "uuid",
      );
    }

    // 3. Validate UUID format if provided
    if (flags.uuid) {
      validateUuidFormat(flags.uuid);
    }

    // 4. Read each file and compute UUID
    const mappings = await mapBounded(
      paths,
      async (path): Promise<ProguardMapping> => {
        const content = await readMappingFile(path);
        const uuid = flags.uuid ?? computeProguardUuid(content);
        return { path, uuid, content };
      },
      CONCURRENCY_LIMIT,
    );

    // 5. Deduplicate mappings with identical content (same UUID = same content)
    const uniqueMappings = deduplicateMappings(mappings);

    if (flags["write-properties"]) {
      await writeProguardUuidsProperty(
        flags["write-properties"],
        uniqueMappings.map((m) => m.uuid),
      );
    }

    // 6. --no-upload: just print UUIDs and return (no auth needed)
    if (flags["no-upload"]) {
      yield new CommandOutput({
        mappings: uniqueMappings.map((m) => ({ path: m.path, uuid: m.uuid })),
        filesUploaded: 0,
      });
      return {
        hint:
          uniqueMappings.length === 1
            ? `UUID: ${uniqueMappings[0]?.uuid}`
            : `Computed UUIDs for ${uniqueMappings.length} mapping files`,
      };
    }

    // 7. Resolve org/project
    const { org, project } = await args.resolved;

    // 8. Upload
    await uploadProguardMappings({
      org,
      project,
      mappings: uniqueMappings,
    });

    // 9. Yield result
    yield new CommandOutput({
      org,
      project,
      mappings: uniqueMappings.map((m) => ({ path: m.path, uuid: m.uuid })),
      filesUploaded: uniqueMappings.length,
    });

    return {
      hint:
        uniqueMappings.length === 1
          ? `Uploaded mapping ${uniqueMappings[0]?.uuid}`
          : `Uploaded ${uniqueMappings.length} mapping files`,
    };
  },
});
