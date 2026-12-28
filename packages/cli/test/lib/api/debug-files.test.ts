/**
 * Tests for the debug information file upload API.
 *
 * Mocks the chunk-upload primitives and the assemble request so the
 * assemble body shape, missing-chunk upload, and the no-wait/wait completion
 * modes can be exercised without a network. `hashBuffer` and `pickUploadEncoding`
 * remain real (they are pure).
 */

import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  type assembleDebugFiles,
  getChunkUploadOptions,
  type uploadChunkPayloads,
} from "../../../src/lib/api/chunk-upload.js";
import {
  ASSEMBLE_BATCH_SIZE,
  type DebugFileUpload,
  type DifFile,
  uploadDebugFiles,
} from "../../../src/lib/api/debug-files.js";
import { TimeoutError, ValidationError } from "../../../src/lib/errors.js";
import { must, at } from "../../helpers.js";

const { assembleMock, uploadChunkPayloadsMock } = vi.hoisted(() => ({
  assembleMock: vi.fn<typeof assembleDebugFiles>(),
  uploadChunkPayloadsMock: vi.fn<typeof uploadChunkPayloads>(() =>
    Promise.resolve(),
  ),
}));

vi.mock("../../../src/lib/region.js", () => ({
  resolveOrgRegion: vi.fn(async () => "https://us.sentry.io"),
}));

vi.mock("../../../src/lib/api/chunk-upload.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../src/lib/api/chunk-upload.js")
    >();
  return {
    ...actual,
    getChunkUploadOptions: vi.fn(async () => ({
      url: "https://us.sentry.io/api/0/chunk-upload/",
      chunkSize: 8192,
      chunksPerRequest: 64,
      maxRequestSize: 1_048_576,
      hashAlgorithm: "sha1",
      concurrency: 8,
      compression: ["gzip"],
    })),
    uploadChunkPayloads: uploadChunkPayloadsMock,
    assembleDebugFiles: assembleMock,
  };
});

type AssembleResponse = Awaited<ReturnType<typeof assembleDebugFiles>>;

/** Build a single debug-file upload payload. */
function makeDif(
  name: string,
  content: string,
  debugId?: string,
): DebugFileUpload {
  return { name, debugId, content: Buffer.from(content) };
}

/** The single checksum key from the most recent assemble body. */
function lastAssembleBody(): Parameters<typeof assembleDebugFiles>[2] {
  return must(assembleMock.mock.calls.at(-1), "assemble was not called")[2];
}

const SOLE = {
  org: "acme",
  project: "app",
};

/** Base server options the mock returns unless a test overrides it. */
const BASE_SERVER_OPTIONS = {
  url: "https://us.sentry.io/api/0/chunk-upload/",
  chunkSize: 8192,
  chunksPerRequest: 64,
  maxRequestSize: 1_048_576,
  hashAlgorithm: "sha1",
  concurrency: 8,
  compression: ["gzip"],
};

/** Override the chunk-upload server options for the current test. */
function setServerOptions(overrides: Record<string, unknown>): void {
  vi.mocked(getChunkUploadOptions).mockResolvedValue({
    ...BASE_SERVER_OPTIONS,
    ...overrides,
  });
}

beforeEach(() => {
  assembleMock.mockReset();
  uploadChunkPayloadsMock.mockClear();
  vi.mocked(getChunkUploadOptions).mockResolvedValue(BASE_SERVER_OPTIONS);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("uploadDebugFiles", () => {
  test("empty input returns no results and makes no requests", async () => {
    const results = await uploadDebugFiles({
      ...SOLE,
      difs: [],
      wait: false,
      maxWaitMs: 1000,
    });
    expect(results).toEqual([]);
    expect(assembleMock).not.toHaveBeenCalled();
  });

  test("assemble body keys by checksum and includes name + debug_id + chunks", async () => {
    const dif = makeDif("libfoo.so", "ELF debug bytes", "abc123-def");
    // The checksum is content-derived, so we capture the request body and
    // echo its keys back as "ok" — server already holds the file, so no-wait
    // completes on the first assemble.
    assembleMock.mockImplementationOnce(
      async (_org, _project, assembleBody) => {
        const body = assembleBody;
        const data: AssembleResponse = {};
        for (const key of Object.keys(body)) {
          data[key] = { state: "ok" };
        }
        return data;
      },
    );

    const results = await uploadDebugFiles({
      ...SOLE,
      difs: [dif],
      wait: false,
      maxWaitMs: 1000,
    });

    const body = lastAssembleBody();
    const keys = Object.keys(body);
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^[0-9a-f]{40}$/);
    const entry = body[at(keys, 0)];
    expect(entry?.name).toBe("libfoo.so");
    expect(entry?.debug_id).toBe("abc123-def");
    expect(Array.isArray(entry?.chunks)).toBe(true);
    expect(entry?.chunks.every((c) => /^[0-9a-f]{40}$/.test(c))).toBe(true);

    expect(results).toHaveLength(1);
    expect(results[0]?.state).toBe("ok");
    expect(results[0]?.name).toBe("libfoo.so");
  });

  test("omits debug_id from the body when not provided", async () => {
    assembleMock.mockImplementationOnce(
      async (_org, _project, assembleBody) => {
        const body = assembleBody;
        const data: AssembleResponse = {};
        for (const key of Object.keys(body)) {
          data[key] = { state: "ok" };
        }
        return data;
      },
    );

    await uploadDebugFiles({
      ...SOLE,
      difs: [makeDif("anon.so", "bytes")],
      wait: false,
      maxWaitMs: 1000,
    });

    const entry = Object.values(lastAssembleBody())[0];
    expect(entry).toBeDefined();
    expect("debug_id" in (entry as object)).toBe(false);
  });

  test("uploads missing chunks then completes (no-wait)", async () => {
    vi.useFakeTimers();
    const dif = makeDif("libbar.so", "more debug bytes", "id-1");

    // First assemble: server is missing the chunk. Second: held (created).
    assembleMock.mockImplementationOnce(
      async (_org, _project, assembleBody) => {
        const body = assembleBody;
        const key = at(Object.keys(body), 0);
        return {
          [key]: { state: "not_found", missingChunks: body[key]?.chunks },
        };
      },
    );
    assembleMock.mockImplementationOnce(
      async (_org, _project, assembleBody) => {
        const key = at(Object.keys(assembleBody), 0);
        return { [key]: { state: "created" } };
      },
    );

    const promise = uploadDebugFiles({
      ...SOLE,
      difs: [dif],
      wait: false,
      maxWaitMs: 60_000,
    });
    await vi.runAllTimersAsync();
    const results = await promise;

    expect(uploadChunkPayloadsMock).toHaveBeenCalled();
    expect(assembleMock).toHaveBeenCalledTimes(2);
    expect(results[0]?.state).toBe("created");
  });

  test("reports upload progress through onProgress", async () => {
    // Varied bytes, so no two chunks share a checksum (shared chunks are
    // sent once).
    const content = Array.from({ length: 20_000 }, (_, i) =>
      String.fromCharCode(33 + (i % 90)),
    ).join("");
    const dif = makeDif("libbar.so", content, "id-1");
    uploadChunkPayloadsMock.mockImplementationOnce(
      async ({ chunks, onUploaded }) => {
        for (const chunk of chunks) {
          onUploaded?.(chunk.size);
        }
      },
    );
    assembleMock.mockImplementationOnce(
      async (_org, _project, assembleBody) => {
        const key = at(Object.keys(assembleBody), 0);
        return {
          [key]: {
            state: "not_found",
            missingChunks: assembleBody[key]?.chunks,
          },
        };
      },
    );
    assembleMock.mockImplementationOnce(
      async (_org, _project, assembleBody) => {
        const key = at(Object.keys(assembleBody), 0);
        return { [key]: { state: "created" } };
      },
    );
    const onProgress = vi.fn();

    await uploadDebugFiles({
      ...SOLE,
      difs: [dif],
      wait: false,
      maxWaitMs: 60_000,
      onProgress,
    });

    // 20 000 bytes at an 8192-byte chunk size: three chunks.
    expect(onProgress.mock.calls.map(([event]) => event)).toEqual([
      { phase: "uploading", files: 1, totalBytes: 20_000 },
      { phase: "upload-progress", uploadedBytes: 8192, totalBytes: 20_000 },
      { phase: "upload-progress", uploadedBytes: 16_384, totalBytes: 20_000 },
      { phase: "upload-progress", uploadedBytes: 20_000, totalBytes: 20_000 },
      { phase: "uploaded", files: 1 },
    ]);
  });

  test("reports progress for chunks re-sent while polling", async () => {
    vi.useFakeTimers();
    const dif = makeDif("libbar.so", "debug bytes", "id-1");
    const missing = async (
      _org: string,
      _project: string,
      assembleBody: Parameters<typeof assembleDebugFiles>[2],
    ): Promise<AssembleResponse> => {
      const key = at(Object.keys(assembleBody), 0);
      return {
        [key]: { state: "not_found", missingChunks: assembleBody[key]?.chunks },
      };
    };
    // Missing on the first assemble, and still missing on the two after the
    // first delivery, so the poll loop re-sends; held on the last.
    assembleMock
      .mockImplementationOnce(missing)
      .mockImplementationOnce(missing)
      .mockImplementationOnce(missing)
      .mockImplementationOnce(async (_org, _project, assembleBody) => {
        const key = at(Object.keys(assembleBody), 0);
        return { [key]: { state: "created" } };
      });
    const onProgress = vi.fn();

    const promise = uploadDebugFiles({
      ...SOLE,
      difs: [dif],
      wait: false,
      maxWaitMs: 60_000,
      onProgress,
    });
    await vi.runAllTimersAsync();
    await promise;

    const phases = onProgress.mock.calls.map(([event]) => event.phase);
    expect(phases).toEqual(["uploading", "uploaded", "uploading", "uploaded"]);
  });

  test("reports up-to-date when the server already holds every chunk", async () => {
    const dif = makeDif("libfoo.so", "debug bytes", "id-1");
    assembleMock.mockImplementationOnce(
      async (_org, _project, assembleBody) => {
        const key = at(Object.keys(assembleBody), 0);
        return { [key]: { state: "ok" } };
      },
    );
    const onProgress = vi.fn();

    await uploadDebugFiles({
      ...SOLE,
      difs: [dif],
      wait: false,
      maxWaitMs: 60_000,
      onProgress,
    });

    expect(uploadChunkPayloadsMock).not.toHaveBeenCalled();
    expect(onProgress.mock.calls.map(([event]) => event)).toEqual([
      { phase: "up-to-date", files: 1 },
    ]);
  });

  test("wait mode reports processing progress on each poll", async () => {
    vi.useFakeTimers();
    const difs = [
      makeDif("a.so", "first debug bytes", "id-a"),
      makeDif("b.so", "second debug bytes", "id-b"),
    ];
    const states = [
      ["assembling", "assembling"],
      ["ok", "assembling"],
      ["ok", "ok"],
    ] as const;
    for (const [first, second] of states) {
      assembleMock.mockImplementationOnce(
        async (_org, _project, assembleBody) => {
          const [a, b] = Object.keys(assembleBody);
          return {
            [must(a, "first key")]: { state: first },
            [must(b, "second key")]: { state: second },
          };
        },
      );
    }
    const onProgress = vi.fn();

    const promise = uploadDebugFiles({
      ...SOLE,
      difs,
      wait: true,
      maxWaitMs: 60_000,
      onProgress,
    });
    await vi.runAllTimersAsync();
    await promise;

    expect(onProgress.mock.calls.map(([event]) => event)).toEqual([
      { phase: "up-to-date", files: 2 },
      { phase: "processing", processed: 0, total: 2 },
      { phase: "processing", processed: 1, total: 2 },
      { phase: "processing", processed: 2, total: 2 },
    ]);
  });

  test("wait mode polls past 'assembling' until terminal 'ok'", async () => {
    vi.useFakeTimers();
    const dif = makeDif("libbaz.so", "debug bytes", "id-2");

    assembleMock.mockImplementationOnce(
      async (_org, _project, assembleBody) => {
        const key = at(Object.keys(assembleBody), 0);
        return { [key]: { state: "assembling" } };
      },
    );
    assembleMock.mockImplementationOnce(
      async (_org, _project, assembleBody) => {
        const key = at(Object.keys(assembleBody), 0);
        return { [key]: { state: "ok" } };
      },
    );

    const promise = uploadDebugFiles({
      ...SOLE,
      difs: [dif],
      wait: true,
      maxWaitMs: 60_000,
    });
    await vi.runAllTimersAsync();
    const results = await promise;

    expect(assembleMock).toHaveBeenCalledTimes(2);
    expect(results[0]?.state).toBe("ok");
  });

  test("wait mode collects an 'error' state without throwing", async () => {
    const dif = makeDif("broken.so", "debug bytes", "id-3");
    assembleMock.mockImplementationOnce(
      async (_org, _project, assembleBody) => {
        const key = at(Object.keys(assembleBody), 0);
        return { [key]: { state: "error", detail: "corrupt object" } };
      },
    );

    const results = await uploadDebugFiles({
      ...SOLE,
      difs: [dif],
      wait: true,
      maxWaitMs: 60_000,
    });

    expect(results[0]?.state).toBe("error");
    expect(results[0]?.detail).toBe("corrupt object");
  });

  test("wait mode throws TimeoutError when assembly does not finish in time", async () => {
    const dif = makeDif("slow.so", "debug bytes", "id-4");
    // Always "assembling" → never terminal. maxWaitMs=0 trips the deadline.
    assembleMock.mockImplementation(async (_org, _project, assembleBody) => {
      const key = at(Object.keys(assembleBody), 0);
      return { [key]: { state: "assembling" } };
    });

    await expect(
      uploadDebugFiles({
        ...SOLE,
        difs: [dif],
        wait: true,
        maxWaitMs: 0,
      }),
    ).rejects.toBeInstanceOf(TimeoutError);
  });

  test("batches multiple files into one assemble request", async () => {
    assembleMock.mockImplementationOnce(
      async (_org, _project, assembleBody) => {
        const body = assembleBody;
        const data: AssembleResponse = {};
        for (const key of Object.keys(body)) {
          data[key] = { state: "ok" };
        }
        return data;
      },
    );

    const results = await uploadDebugFiles({
      ...SOLE,
      difs: [makeDif("a.so", "alpha", "id-a"), makeDif("b.so", "beta", "id-b")],
      wait: false,
      maxWaitMs: 1000,
    });

    expect(assembleMock).toHaveBeenCalledTimes(1);
    expect(Object.keys(lastAssembleBody())).toHaveLength(2);
    expect(results).toHaveLength(2);
  });

  test("includes code_id and shader_group only when provided", async () => {
    assembleMock.mockImplementation(async (_org, _project, assembleBody) => {
      const body = assembleBody;
      const data: AssembleResponse = {};
      for (const key of Object.keys(body)) {
        data[key] = { state: "ok" };
      }
      return data;
    });

    await uploadDebugFiles({
      ...SOLE,
      difs: [
        {
          ...makeDif(
            "shader.dxil",
            "DXBC shader",
            "a223507a-29b5-0f71-32d4-4901c2228311",
          ),
          codeId: "d9a5d2fa49f0cf6c",
          shaderGroup: "Global/FSentryTestCS/0",
        },
      ],
      wait: false,
      maxWaitMs: 1000,
    });
    const [entry] = Object.values(lastAssembleBody()) as Record<
      string,
      unknown
    >[];
    expect(entry?.["code_id"]).toBe("d9a5d2fa49f0cf6c");
    expect(entry?.["shader_group"]).toBe("Global/FSentryTestCS/0");

    await uploadDebugFiles({
      ...SOLE,
      difs: [makeDif("libfoo.so", "ELF debug bytes", "abc123-def")],
      wait: false,
      maxWaitMs: 1000,
    });
    const [plain] = Object.values(lastAssembleBody()) as Record<
      string,
      unknown
    >[];
    expect(plain).not.toHaveProperty("code_id");
    expect(plain).not.toHaveProperty("shader_group");
  });

  test("splits the assemble request into batches and merges the responses", async () => {
    assembleMock.mockImplementation(async (_org, _project, assembleBody) => {
      const body = assembleBody;
      const data: AssembleResponse = {};
      for (const key of Object.keys(body)) {
        data[key] = { state: "ok" };
      }
      return data;
    });
    const difs = Array.from({ length: ASSEMBLE_BATCH_SIZE + 1 }, (_, i) =>
      makeDif(`f${i}.so`, `bytes ${i}`, `id-${i}`),
    );

    const results = await uploadDebugFiles({
      ...SOLE,
      difs,
      wait: false,
      maxWaitMs: 1000,
    });

    expect(assembleMock).toHaveBeenCalledTimes(2);
    const sizes = assembleMock.mock.calls.map(
      (call) => Object.keys(call[2]).length,
    );
    expect(sizes).toEqual([ASSEMBLE_BATCH_SIZE, 1]);
    expect(results).toHaveLength(ASSEMBLE_BATCH_SIZE + 1);
    expect(results.every((r) => r.state === "ok")).toBe(true);
  });

  test("re-sends every chunk when server response omits a file's entry", async () => {
    // First call: server has no record of either file (entries missing).
    // Second call: server holds both files. No-wait completes on the second
    // call after the chunks are re-uploaded.
    assembleMock.mockImplementationOnce(async () => ({}));
    assembleMock.mockImplementationOnce(
      async (_org, _project, assembleBody) => {
        const body = assembleBody;
        const data: AssembleResponse = {};
        for (const key of Object.keys(body)) {
          data[key] = { state: "ok" };
        }
        return data;
      },
    );

    await uploadDebugFiles({
      ...SOLE,
      difs: [makeDif("missing.so", "alpha", "id-a")],
      wait: false,
      maxWaitMs: 60_000,
    });

    // First call has the file's entry missing from response, so all its
    // chunks must have been queued for re-upload.
    expect(uploadChunkPayloadsMock).toHaveBeenCalled();
    const firstCall = uploadChunkPayloadsMock.mock.calls[0]?.[0];
    const passedChunks = firstCall?.chunks as unknown[];
    expect(passedChunks.length).toBeGreaterThan(0);
  });

  test("re-sends every chunk when entry state is not_found without missingChunks", async () => {
    // Server returns `not_found` but omits the `missingChunks` field — the
    // client must still upload all chunks for that file, otherwise the loop
    // would poll forever without sending anything.
    assembleMock.mockImplementationOnce(
      async (_org, _project, assembleBody) => {
        const key = at(Object.keys(assembleBody), 0);
        return { [key]: { state: "not_found" } };
      },
    );
    assembleMock.mockImplementationOnce(
      async (_org, _project, assembleBody) => {
        const key = at(Object.keys(assembleBody), 0);
        return { [key]: { state: "ok" } };
      },
    );

    await uploadDebugFiles({
      ...SOLE,
      difs: [makeDif("silent.so", "alpha", "id-x")],
      wait: false,
      maxWaitMs: 60_000,
    });

    const firstCall = uploadChunkPayloadsMock.mock.calls[0]?.[0];
    const passedChunks = firstCall?.chunks as unknown[];
    // Must contain the file's chunk checksums, not be empty.
    expect(passedChunks.length).toBeGreaterThan(0);
  });

  test("does not assemble oversized files but reports them as failures", async () => {
    setServerOptions({ maxFileSize: 5 });
    assembleMock.mockImplementationOnce(
      async (_org, _project, assembleBody) => {
        const body = assembleBody;
        const data: AssembleResponse = {};
        for (const key of Object.keys(body)) {
          data[key] = { state: "ok" };
        }
        return data;
      },
    );

    const results = await uploadDebugFiles({
      ...SOLE,
      // "small" is 5 bytes (<= cap), "this-one-is-too-long" exceeds it.
      difs: [
        makeDif("small.so", "small", "id-ok"),
        makeDif("big.so", "this-one-is-too-long", "id-big"),
      ],
      wait: false,
      maxWaitMs: 1000,
    });

    // Only the in-cap file is actually assembled.
    const body = lastAssembleBody();
    const names = Object.values(body).map((e) => e.name);
    expect(names).toEqual(["small.so"]);

    // But the oversized file is surfaced as an `error` result so a partial
    // drop yields a non-zero exit instead of a silent success.
    expect(results).toHaveLength(2);
    const small = results.find((r) => r.name === "small.so");
    const big = results.find((r) => r.name === "big.so");
    expect(small?.state).toBe("ok");
    expect(big?.state).toBe("error");
    expect(big?.detail).toMatch(/maximum file size/);
  });

  test("throws when every file exceeds the server maxFileSize", async () => {
    setServerOptions({ maxFileSize: 1 });

    await expect(
      uploadDebugFiles({
        ...SOLE,
        difs: [makeDif("big.so", "way too large", "id-big")],
        wait: false,
        maxWaitMs: 1000,
      }),
    ).rejects.toThrow(/exceed the maximum file size/);
    expect(assembleMock).not.toHaveBeenCalled();
  });

  test("clamps the wait to the server maxWait (reflected in the timeout)", async () => {
    setServerOptions({ maxWait: 1 });
    vi.useFakeTimers();
    // Always "assembling" → never terminal. The clamped 1s deadline trips
    // well before the requested 60s.
    assembleMock.mockImplementation(async (_org, _project, assembleBody) => {
      const key = at(Object.keys(assembleBody), 0);
      return { [key]: { state: "assembling" } };
    });

    const promise = uploadDebugFiles({
      ...SOLE,
      difs: [makeDif("slow.so", "debug bytes", "id-slow")],
      wait: true,
      maxWaitMs: 60_000,
    }).catch((caught: unknown) => caught);
    await vi.runAllTimersAsync();
    const err = await promise;

    expect(err).toBeInstanceOf(TimeoutError);
    expect((err as TimeoutError).message).toContain("within 1s");
  });

  test("does not clamp when the server advertises no maxWait (0)", async () => {
    setServerOptions({ maxWait: 0 });
    const dif = makeDif("ok.so", "debug bytes", "id-ok");
    assembleMock.mockImplementationOnce(
      async (_org, _project, assembleBody) => {
        const key = at(Object.keys(assembleBody), 0);
        return { [key]: { state: "ok" } };
      },
    );

    const results = await uploadDebugFiles({
      ...SOLE,
      difs: [dif],
      wait: true,
      maxWaitMs: 60_000,
    });

    expect(results[0]?.state).toBe("ok");
  });
});

describe("uploadDebugFiles with a file left on disk", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "dif-upload-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /** Varied bytes, so no two 8192-byte chunks share a checksum. */
  const BYTES = Buffer.from(
    Array.from({ length: 20_000 }, (_, i) => 33 + (i % 90)),
  );

  async function writeDif(
    bytes: Buffer,
    scannedBytes: Buffer = bytes,
  ): Promise<DifFile> {
    const path = join(dir, "libfoo.so");
    await writeFile(path, bytes);
    return {
      path,
      size: scannedBytes.length,
      sha1: createHash("sha1").update(scannedBytes).digest("hex"),
    };
  }

  test("hashes the file and reads its missing chunks from disk", async () => {
    const file = await writeDif(BYTES);
    let sent: Buffer[] = [];
    uploadChunkPayloadsMock.mockImplementationOnce(async ({ chunks }) => {
      sent = await Promise.all(chunks.map((chunk) => chunk.read()));
    });
    assembleMock.mockImplementationOnce(
      async (_org, _project, assembleBody) => {
        const key = at(Object.keys(assembleBody), 0);
        return {
          [key]: {
            state: "not_found",
            missingChunks: assembleBody[key]?.chunks,
          },
        };
      },
    );
    assembleMock.mockImplementationOnce(
      async (_org, _project, assembleBody) => {
        const key = at(Object.keys(assembleBody), 0);
        return { [key]: { state: "created" } };
      },
    );

    await uploadDebugFiles({
      ...SOLE,
      difs: [{ name: "libfoo.so", content: file }],
      wait: false,
      maxWaitMs: 60_000,
    });

    expect(Object.keys(lastAssembleBody())).toEqual([file.sha1]);
    expect(sent).toHaveLength(3);
    expect(Buffer.concat(sent)).toEqual(BYTES);
  });

  test("refuses a file that changed after it was scanned", async () => {
    const file = await writeDif(
      BYTES,
      Buffer.from("the bytes that were scanned"),
    );

    const upload = uploadDebugFiles({
      ...SOLE,
      difs: [{ name: "libfoo.so", content: file }],
      wait: false,
      maxWaitMs: 60_000,
    });

    await expect(upload).rejects.toThrow(ValidationError);
    await expect(upload).rejects.toThrow("changed after it was scanned");
    expect(assembleMock).not.toHaveBeenCalled();
  });
});
