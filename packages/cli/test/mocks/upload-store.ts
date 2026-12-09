/**
 * Mock routes that store what the CLI uploads and serve it back the way
 * Sentry serves it to Symbolicator.
 *
 * Covers the chunk-upload protocol (chunk options, chunk POSTs, artifact
 * bundle and debug file assembly) and Symbolicator's two Sentry lookup
 * endpoints: the JS artifact lookup and the native debug file search. The
 * lookup responses follow `symbolicator-js/src/api_lookup.rs` and
 * `symbolicator-service/src/download/sentry.rs`.
 */

import { createHash } from "node:crypto";
import type { MockRoute } from "./server.js";

/** Chunk-upload options; no compression keeps chunks byte-for-byte. */
const CHUNK_OPTIONS = {
  chunkSize: 8 * 1024 * 1024,
  chunksPerRequest: 64,
  maxRequestSize: 32 * 1024 * 1024,
  maxFileSize: 0,
  maxWait: 0,
  hashAlgorithm: "sha1",
  concurrency: 1,
  compression: [] as string[],
};

/** A debug file stored by the DIF assemble endpoint. */
type StoredDif = {
  id: string;
  name: string;
  debugId: string;
  bytes: Buffer;
};

export type UploadStore = {
  /** Routes to pass to `createMockServer`, before `apiRoutes`. */
  routes: MockRoute[];
  /** Debug files assembled so far, in upload order. */
  difs: StoredDif[];
  /** Path of the JS artifact lookup for a Symbolicator `sentry` source. */
  jsLookupPath: string;
  /** Path of the debug file search for a Symbolicator `sentry` source. */
  difLookupPath: string;
};

type AssembleRequest = {
  checksum: string;
  chunks: string[];
};

/** Concatenate the chunks of a file, or list the ones not uploaded yet. */
function assemble(
  chunks: Map<string, Buffer>,
  { checksum, chunks: chunkIds }: AssembleRequest,
): { missing: string[]; bytes?: Buffer } {
  const missing = chunkIds.filter((sha1) => !chunks.has(sha1));
  if (missing.length > 0) {
    return { missing };
  }
  const bytes = Buffer.concat(chunkIds.map((sha1) => chunks.get(sha1)!));
  const actual = createHash("sha1").update(bytes).digest("hex");
  if (actual !== checksum) {
    throw new Error(`Assembled file checksum ${actual} != ${checksum}`);
  }
  return { missing: [], bytes };
}

/** Symbolicator compares debug IDs without dashes or case. */
function normalizeDebugId(debugId: string): string {
  return debugId.replaceAll("-", "").toLowerCase();
}

export function createUploadStore(): UploadStore {
  const chunks = new Map<string, Buffer>();
  const bundles: Buffer[] = [];
  const difs: StoredDif[] = [];
  const jsLookupPath = "/symbolicator/js-lookup/";
  const difLookupPath = "/symbolicator/difs/";

  const routes: MockRoute[] = [
    {
      method: "GET",
      path: "/api/0/organizations/:orgSlug/chunk-upload/",
      response: (req) => ({
        body: { ...CHUNK_OPTIONS, url: new URL(req.url).href },
      }),
    },
    {
      method: "POST",
      path: "/api/0/organizations/:orgSlug/chunk-upload/",
      response: async (req) => {
        const form = await req.formData();
        const uploaded = await Promise.all(
          [...form.values()]
            .filter((value): value is File => typeof value !== "string")
            .map(async (file) => Buffer.from(await file.arrayBuffer())),
        );
        for (const bytes of uploaded) {
          chunks.set(createHash("sha1").update(bytes).digest("hex"), bytes);
        }
        return { body: {} };
      },
    },
    {
      method: "POST",
      path: "/api/0/organizations/:orgSlug/artifactbundle/assemble/",
      response: async (req) => {
        const request = (await req.json()) as AssembleRequest;
        const { missing, bytes } = assemble(chunks, request);
        if (!bytes) {
          return { body: { state: "not_found", missingChunks: missing } };
        }
        bundles.push(bytes);
        return { body: { state: "ok", missingChunks: [] } };
      },
    },
    {
      method: "POST",
      path: "/api/0/projects/:orgSlug/:projectSlug/files/difs/assemble/",
      response: async (req) => {
        const files = (await req.json()) as Record<
          string,
          { name: string; debug_id?: string; chunks: string[] }
        >;
        const result: Record<string, unknown> = {};
        for (const [checksum, file] of Object.entries(files)) {
          const { missing, bytes } = assemble(chunks, {
            checksum,
            chunks: file.chunks,
          });
          if (!bytes) {
            result[checksum] = { state: "not_found", missingChunks: missing };
            continue;
          }
          if (!difs.some((dif) => dif.id === checksum)) {
            difs.push({
              id: checksum,
              name: file.name,
              debugId: file.debug_id ?? "",
              bytes,
            });
          }
          result[checksum] = { state: "ok", missingChunks: [] };
        }
        return { body: result };
      },
    },
    {
      // Sentry answers with the bundles that hold the requested debug IDs.
      // Every stored bundle is returned; Symbolicator finds the files in them.
      method: "GET",
      path: jsLookupPath,
      response: (req) => {
        const url = new URL(req.url);
        if (url.searchParams.has("id")) {
          const bundle = bundles[Number(url.searchParams.get("id"))];
          return bundle ? { raw: bundle } : { status: 404 };
        }
        return {
          body: bundles.map((_bundle, id) => {
            const download = new URL(url.pathname, url.origin);
            download.searchParams.set("id", String(id));
            return {
              type: "bundle",
              id: String(id),
              url: download.href,
              resolved_with: "debug-id",
            };
          }),
        };
      },
    },
    {
      method: "GET",
      path: difLookupPath,
      response: (req) => {
        const params = new URL(req.url).searchParams;
        const id = params.get("id");
        if (id) {
          const dif = difs.find((d) => d.id === id);
          return dif ? { raw: dif.bytes } : { status: 404 };
        }
        const debugId = normalizeDebugId(params.get("debug_id") ?? "");
        return {
          body: difs
            .filter((dif) => normalizeDebugId(dif.debugId) === debugId)
            .map((dif) => ({
              id: dif.id,
              debugId: dif.debugId,
              objectName: dif.name,
              // Symbolicator filters the search results by file type.
              symbolType: "elf",
            })),
        };
      },
    },
  ];

  return { routes, difs, jsLookupPath, difLookupPath };
}
