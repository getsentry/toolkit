/**
 * Sourcemap Upload API
 *
 * Implements artifact bundle building and upload for sourcemaps.
 * The underlying chunk-upload protocol (chunking, hashing, codec
 * selection, chunk upload, assembly polling) lives in
 * {@link ./chunk-upload.ts} and is shared with other upload flows
 * (e.g. ProGuard DIF uploads).
 *
 * Protocol overview:
 * 1. GET  chunk-upload options (chunk size, concurrency, compression)
 * 2. Build artifact bundle ZIP (streaming to disk via {@link ZipWriter})
 * 3. Split ZIP into chunks, compute SHA-1 checksums
 * 4. POST assemble request → server reports missing chunks
 * 5. Upload missing chunks in parallel as multipart/form-data
 * 6. Poll assemble endpoint until complete
 */

import { readFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApiError } from "../errors.js";
import { resolveOrgRegion } from "../region.js";
import { ZipWriter } from "../sourcemap/zip.js";
import {
  assembleArtifactBundle,
  type ChunkInfo,
  type ChunkServerOptions,
  getChunkUploadOptions,
  hashChunks,
  pollAssembly,
  uploadMissingChunks,
} from "./chunk-upload.js";

// ── Re-exports for backward compatibility ───────────────────────────
// These were originally defined in this module. External consumers
// (commands, tests) may still import them from here.
// backward-compat re-exports, not a barrel
export {
  type AssembleResponse,
  AssembleResponseSchema,
  type ChunkServerOptions,
  ChunkServerOptionsSchema,
  encodeChunk,
  getChunkUploadOptions,
  hashChunks,
  pickUploadEncoding,
  type UploadEncoding,
} from "./chunk-upload.js";

// ── Types ───────────────────────────────────────────────────────────

/** A source file to include in the artifact bundle. */
export type ArtifactFile = {
  /**
   * Filesystem path to the file. Read from disk unless {@link ArtifactFile.content}
   * is set; for inline sourcemaps (which have no `.map` file) this is
   * informational only.
   */
  path: string;
  /**
   * In-memory file content. When set, {@link buildArtifactBundle} uses this
   * instead of reading from `path`. Used for inline sourcemaps that have no
   * standalone `.map` file on disk.
   */
  content?: Buffer;
  /** Debug ID injected into this file (from {@link injectDebugId}). Omitted when uploading without rewriting. */
  debugId?: string;
  /**
   * File type for the manifest.
   * `"minified_source"` for JS files, `"source_map"` for .map files.
   */
  type: "minified_source" | "source_map";
  /**
   * The URL this file will be served at (with `~` prefix convention).
   * Example: `"~/$bunfs/root/bin.js"`
   */
  url: string;
  /**
   * Optional sourcemap reference for the `Sourcemap` header (minified_source entries).
   * Relative URL from the JS file to its map, e.g., `"bin.js.map"` or `"maps/app.js.map"`.
   */
  sourcemapFilename?: string;
};

/** Options for {@link uploadSourcemaps}. */
export type UploadOptions = {
  /** Organization slug. */
  org: string;
  /** Project slug. */
  project: string;
  /** Release version (optional — debug IDs can work without releases). */
  release?: string | undefined;
  /** Distribution identifier (optional — disambiguates builds within a release). */
  dist?: string | undefined;
  /** Files to upload (must already have debug IDs injected). */
  files: ArtifactFile[];
  /**
   * Block until the server finishes processing the uploaded bundle (state
   * `"ok"`), not just accepting it (`"created"`). Defaults to `false`, which
   * returns as soon as the chunks are assembled.
   */
  wait?: boolean;
  /** Cap on the {@link wait} poll, in milliseconds. Ignored unless `wait`. */
  maxWaitMs?: number;
};

/** Default cap on server-side processing wait (5 minutes), matching the legacy CLI. */
export const DEFAULT_UPLOAD_MAX_WAIT_MS = 300_000;

// ── Helpers ─────────────────────────────────────────────────────────

/**
 * Convert a `~`-prefixed URL to the bundle path used inside the ZIP.
 *
 * `"~/foo/bar.js"` → `"_/_/foo/bar.js"`, other URLs get `"_/"` prefix.
 */
function urlToBundlePath(url: string): string {
  return url.startsWith("~/") ? `_/_/${url.slice(2)}` : `_/${url}`;
}

/** First bytes of a Hermes bytecode file (`sentry-cli`'s `is_hermes_bytecode`). */
const HERMES_MAGIC = Buffer.from([
  0xc6, 0x1f, 0xbc, 0x03, 0xc1, 0x03, 0x19, 0x1f,
]);

/** Whether `bytes` is a Hermes bytecode bundle, by its magic number. */
export function isHermesBytecode(bytes: Uint8Array): boolean {
  return (
    bytes.length >= HERMES_MAGIC.length &&
    HERMES_MAGIC.equals(bytes.subarray(0, HERMES_MAGIC.length))
  );
}

/**
 * Read the bytes to store for `file`.
 *
 * Hermes bytecode is stored as an empty entry. Symbolicator reads a minified
 * source as UTF-8 text, so bytecode counts as a missing source and the frame
 * is never mapped. With an empty entry it applies the source map, which is
 * all a Hermes frame (`1:<bytecode offset>`) needs.
 */
async function readEntry(file: ArtifactFile): Promise<Buffer> {
  // Prefer in-memory content (inline sourcemaps); otherwise read from disk.
  const bytes = file.content ?? (await readFile(file.path));
  if (file.type === "minified_source" && isHermesBytecode(bytes)) {
    return Buffer.alloc(0);
  }
  return bytes;
}

// ── API Functions ───────────────────────────────────────────────────

/**
 * Build an artifact bundle ZIP at the given path.
 *
 * Streams DEFLATE entries to disk via {@link ZipWriter.addEntries},
 * which compresses several files at once and bounds how many are held
 * in memory.
 *
 * Entries are always DEFLATE'd. Sentry stores the assembled ZIP as
 * uploaded, so compression inside the ZIP is the only compression the
 * bundle keeps at rest; a wire codec is decoded before storage.
 *
 * @param outputPath - Where to write the ZIP file
 * @param files - Source files and sourcemaps to include
 * @param options.org / project / release - Bundle metadata
 */
export async function buildArtifactBundle(
  outputPath: string,
  files: ArtifactFile[],
  options: {
    org: string;
    project: string;
    release?: string | undefined;
    dist?: string | undefined;
  },
): Promise<void> {
  // Build manifest.json
  const filesManifest: Record<
    string,
    {
      url: string;
      type: string;
      headers: Record<string, string>;
    }
  > = {};

  for (const file of files) {
    const bundlePath = urlToBundlePath(file.url);
    const headers: Record<string, string> = {};
    if (file.debugId) {
      headers["debug-id"] = file.debugId;
    }
    if (file.sourcemapFilename) {
      headers["Sourcemap"] = file.sourcemapFilename;
    }

    filesManifest[bundlePath] = {
      url: file.url,
      type: file.type,
      headers,
    };
  }

  const manifest = JSON.stringify({
    org: options.org,
    project: options.project,
    ...(options.release ? { release: options.release } : {}),
    ...(options.dist ? { dist: options.dist } : {}),
    files: filesManifest,
  });

  // Stream ZIP entries to disk
  const zip = await ZipWriter.create(outputPath);
  try {
    await zip.addEntry("manifest.json", Buffer.from(manifest, "utf-8"));
    await zip.addEntries(
      files.map((file) => ({
        name: urlToBundlePath(file.url),
        read: () => readEntry(file),
      })),
    );

    await zip.finalize();
  } catch (error) {
    // Close handle without finalizing on entry write failure
    await zip.close();
    throw error;
  }
}

/**
 * Upload sourcemaps to Sentry using the chunk-upload + assemble protocol.
 *
 * This is the main entry point that orchestrates the full upload flow:
 * build artifact bundle → chunk → upload missing → assemble.
 *
 * @param options - Upload configuration (org, project, release, files)
 * @throws {ApiError} If the upload or assembly fails
 */
export async function uploadSourcemaps(options: UploadOptions): Promise<void> {
  const { org, project, release, dist, files, wait, maxWaitMs } = options;

  // Step 1: Get chunk upload configuration
  const serverOptions = await getChunkUploadOptions(org);

  // Step 2: Build artifact bundle ZIP to a temp file, then upload
  const tmpZipPath = join(tmpdir(), `sentry-artifact-bundle-${Date.now()}.zip`);
  try {
    await buildArtifactBundle(tmpZipPath, files, {
      org,
      project,
      release,
      dist,
    });
    await uploadArtifactBundle({
      tmpZipPath,
      org,
      project,
      release,
      dist,
      serverOptions,
      wait: wait ?? false,
      maxWaitMs: maxWaitMs ?? DEFAULT_UPLOAD_MAX_WAIT_MS,
    });
  } finally {
    // Always clean up the temp file
    // oxlint-disable-next-line sentry-cli/no-silent-catch -- grandfathered silent catch — see #1531; drain by adding log.debug()/log.warn() or re-throwing.
    await unlink(tmpZipPath).catch(() => {
      // Best-effort cleanup — OS temp directory will eventually purge it
    });
  }
}

/**
 * Upload an already-built artifact bundle ZIP to Sentry.
 *
 * Handles steps 3–6 of the upload protocol: chunk + hash → assemble →
 * upload missing → poll. Separated from {@link uploadSourcemaps} to keep
 * the try/finally cleanup boundary clean.
 */
async function uploadArtifactBundle(opts: {
  tmpZipPath: string;
  org: string;
  project: string;
  release: string | undefined;
  dist: string | undefined;
  serverOptions: ChunkServerOptions;
  wait: boolean;
  maxWaitMs: number;
}): Promise<void> {
  const {
    tmpZipPath,
    org,
    project,
    release,
    dist,
    serverOptions,
    wait,
    maxWaitMs,
  } = opts;
  // Step 3: Split into chunks, hash each chunk + compute overall checksum
  const { chunks, overallChecksum } = await hashChunks(
    tmpZipPath,
    serverOptions.chunkSize,
  );

  const regionUrl = await resolveOrgRegion(org);

  // Step 4: Request assembly — server tells us which chunks it needs
  const assembleBody = {
    checksum: overallChecksum,
    chunks: chunks.map((c: ChunkInfo) => c.sha1),
    projects: [project],
    ...(release ? { version: release } : {}),
    ...(dist ? { dist } : {}),
  };

  const assembleEndpoint = `organizations/${org}/artifactbundle/assemble/`;
  const firstAssemble = await assembleArtifactBundle(org, assembleBody);

  // Fail fast on server-side assembly error
  if (firstAssemble.state === "error") {
    throw new ApiError(
      "Artifact bundle assembly failed",
      500,
      firstAssemble.detail ?? "Unknown error",
      assembleEndpoint,
    );
  }

  // Fully assembled — nothing more to do regardless of wait.
  if (firstAssemble.state === "ok") {
    return;
  }

  // Accepted but not yet processed. Without --wait we're done; with --wait we
  // fall through to poll for full processing.
  if (firstAssemble.state === "created" && !wait) {
    return;
  }

  // Step 5: Upload missing chunks in parallel (a no-op when none are missing).
  await uploadMissingChunks({
    chunks,
    missingChecksums: new Set(firstAssemble.missingChunks ?? []),
    tmpZipPath,
    serverOptions,
    // No wire codec: the ZIP entries are already DEFLATE'd, so zstd or
    // gzip on top costs CPU for almost no wire savings.
    encoding: undefined,
    regionUrl,
  });

  // Step 6: Poll assemble endpoint. With --wait, block until fully processed
  // ("ok"); otherwise return as soon as the chunks are accepted ("created").
  await pollAssembly({
    assemble: () => assembleArtifactBundle(org, assembleBody),
    endpoint: assembleEndpoint,
    entityName: "Artifact bundle",
    waitForOk: wait,
    deadlineMs: maxWaitMs,
  });
}
