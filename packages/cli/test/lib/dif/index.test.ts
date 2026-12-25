/**
 * Tests for the DIF (debug information file) parser.
 *
 * Uses Breakpad symbol files as fixtures because they are a deterministic,
 * portable TEXT format — no committed binary fixtures or platform-specific
 * system binaries required. The same WASM code path parses Mach-O/ELF/PE/PDB.
 */

import { readFileSync } from "node:fs";
import { Archive, DebugSession, ObjectFile, PeFile } from "@sentry/symbolic";
import { unzipSync } from "fflate";
import { afterEach, describe, expect, test, vi } from "vitest";
import { reportCliError } from "../../../src/lib/error-reporting.js";
import {
  createIl2cppLineMapping,
  createSourceBundle,
  createSourceBundleFromPaths,
  type DifObjectInfo,
  extractEmbeddedPpdb,
  listSources,
  parseDebugFile,
  peekFormat,
  selectBundledObject,
  splitDebugFile,
} from "../../../src/lib/dif/index.js";
import {
  WATCH_ARM64_32_DEBUG_ID,
  WATCH_ARM64_DEBUG_ID,
  watchFatMachO,
} from "../../fixtures/dif/macho.js";

vi.mock("../../../src/lib/error-reporting.js", () => ({
  reportCliError: vi.fn(),
}));

/** A minimal, valid Breakpad symbol file with a known debug id + code id. */
const BREAKPAD_FIXTURE = [
  "MODULE Linux x86_64 0F13A5DA412AFBF7C8662048F3294F3D0 example",
  "INFO CODE_ID DAA5130F2A41F7FBC8662048F3294F3D439CA7FF",
  "FUNC 1000 10 0 main",
  "1000 10 42 1",
  "PUBLIC 2000 0 some_symbol",
].join("\n");

/** Breakpad file that references one source file (FILE 0) via a line record. */
const BREAKPAD_WITH_SOURCE = [
  "MODULE Linux x86_64 0F13A5DA412AFBF7C8662048F3294F3D0 example",
  "INFO CODE_ID DAA5130F2A41F7FBC8662048F3294F3D439CA7FF",
  "FILE 0 /src/example.c",
  "FUNC 1000 10 0 main",
  "1000 10 42 0",
].join("\n");

function toBytes(s: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(s);
}

describe("peekFormat", () => {
  test("detects breakpad", () => {
    expect(peekFormat(toBytes(BREAKPAD_FIXTURE))).toBe("breakpad");
  });

  test("returns unknown for unrecognized data", () => {
    expect(peekFormat(toBytes("not an object file"))).toBe("unknown");
  });

  test("returns unknown for empty input", () => {
    expect(peekFormat(new Uint8Array())).toBe("unknown");
  });
});

describe("parseDebugFile", () => {
  test("extracts metadata from a Breakpad file", () => {
    const archive = parseDebugFile(toBytes(BREAKPAD_FIXTURE));
    expect(archive.fileFormat).toBe("breakpad");
    expect(archive.objects).toHaveLength(1);

    const obj = archive.objects[0];
    expect(obj).toBeDefined();
    expect(obj?.debugId).toBe("0f13a5da-412a-fbf7-c866-2048f3294f3d");
    expect(obj?.codeId).toBe("daa5130f2a41f7fbc8662048f3294f3d439ca7ff");
    expect(obj?.arch).toBe("x86_64");
    expect(obj?.fileFormat).toBe("breakpad");
    expect(obj?.hasSymbols).toBe(true);
  });

  test("normalizes the debug id to lowercase UUID form", () => {
    const archive = parseDebugFile(toBytes(BREAKPAD_FIXTURE));
    expect(archive.objects[0]?.debugId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });

  test("is deterministic for the same input", () => {
    const a = parseDebugFile(toBytes(BREAKPAD_FIXTURE));
    const b = parseDebugFile(toBytes(BREAKPAD_FIXTURE));
    expect(a).toEqual(b);
  });

  test("throws on unrecognized data", () => {
    expect(() => parseDebugFile(toBytes("not an object file"))).toThrow();
  });

  test("throws on empty input", () => {
    expect(() => parseDebugFile(new Uint8Array())).toThrow();
  });

  test("renders a nil debug id as the hyphenated nil UUID", () => {
    // Guards the check command's nil-id sentinel against format drift.
    const archive = parseDebugFile(
      toBytes("MODULE Linux x86_64 000000000000000000000000000000000 x"),
    );
    expect(archive.objects[0]?.debugId).toBe(
      "00000000-0000-0000-0000-000000000000",
    );
  });
});

describe("splitDebugFile", () => {
  test("returns a single-object file as-is", () => {
    const data = toBytes(BREAKPAD_FIXTURE);
    const files = splitDebugFile(data);
    expect(files).toHaveLength(1);
    expect(files[0]?.data).toBe(data);
    expect(files[0]?.object.debugId).toBe(
      "0f13a5da-412a-fbf7-c866-2048f3294f3d",
    );
  });

  test("splits a fat Mach-O into one standalone file per slice", () => {
    const files = splitDebugFile(new Uint8Array(watchFatMachO()));
    expect(files.map((f) => f.object.debugId)).toEqual([
      WATCH_ARM64_DEBUG_ID,
      WATCH_ARM64_32_DEBUG_ID,
    ]);
    for (const { object, data } of files) {
      expect(parseDebugFile(data).objects.map((o) => o.debugId)).toEqual([
        object.debugId,
      ]);
    }
  });
});

describe("createSourceBundle", () => {
  test("bundles a referenced source file supplied by the provider", () => {
    const requested: string[] = [];
    const result = createSourceBundle(
      toBytes(BREAKPAD_WITH_SOURCE),
      "example",
      (path) => {
        requested.push(path);
        return toBytes(`// ${path}`);
      },
    );

    expect(requested).toContain("/src/example.c");
    expect(result.fileCount).toBe(1);
    expect(result.debugId).toBe("0f13a5da-412a-fbf7-c866-2048f3294f3d");
    expect(result.bundle).toBeInstanceOf(Uint8Array);
    expect((result.bundle as Uint8Array).length).toBeGreaterThan(0);
  });

  test("produces no bundle when the provider supplies nothing", () => {
    const result = createSourceBundle(
      toBytes(BREAKPAD_WITH_SOURCE),
      "example",
      () => null,
    );
    expect(result.fileCount).toBe(0);
    expect(result.bundle).toBeNull();
  });

  test("produces no bundle when the object references no sources", () => {
    const result = createSourceBundle(
      toBytes(BREAKPAD_FIXTURE),
      "example",
      () => toBytes("unused"),
    );
    expect(result.fileCount).toBe(0);
    expect(result.bundle).toBeNull();
  });

  test("surfaces a provider error as a throw (not a silent partial bundle)", () => {
    // The error crosses the wasm boundary, so the original message isn't
    // preserved; what matters is that it throws rather than skipping silently.
    expect(() =>
      createSourceBundle(toBytes(BREAKPAD_WITH_SOURCE), "example", () => {
        throw new Error("read failed");
      }),
    ).toThrow();
  });

  test("throws on unrecognized data", () => {
    expect(() =>
      createSourceBundle(toBytes("not an object file"), "x", () => null),
    ).toThrow();
  });
});

describe("createSourceBundleFromPaths", () => {
  const PDB = new URL(
    "../../fixtures/dif/probe/CrashWithException.pdb",
    import.meta.url,
  );

  /** The files of a bundle by name. */
  function unzipBundle(bundle: Uint8Array | null): Record<string, string> {
    const files = unzipSync(bundle as Uint8Array);
    return Object.fromEntries(
      Object.entries(files).map(([name, data]) => [
        name,
        new TextDecoder().decode(data),
      ]),
    );
  }

  test("builds the same bundle as a full parse", () => {
    const data = new Uint8Array(readFileSync(PDB));
    const object = parseDebugFile(data).objects[0] as DifObjectInfo;
    const paths = listSources(data).objects[0]?.files.map((file) => file.path);
    const readSource = (path: string) =>
      path.endsWith(".h") ? toBytes(`// ${path}`) : null;

    const parsed = createSourceBundle(data, "Crash.pdb", readSource);
    const listed = createSourceBundleFromPaths(
      object,
      "Crash.pdb",
      new Set(paths),
      readSource,
    );

    expect(parsed.fileCount).toBeGreaterThan(0);
    expect({ ...listed, bundle: null }).toEqual({ ...parsed, bundle: null });
    expect(unzipBundle(listed.bundle)).toEqual(unzipBundle(parsed.bundle));
  });

  test("skips files that are missing or not UTF-8", () => {
    const contents: Record<string, Uint8Array> = {
      "/src/a.c": toBytes("int a;"),
      "/src/b.bin": new Uint8Array([0xff, 0xfe]),
    };
    const result = createSourceBundleFromPaths(
      { arch: "x86_64", debugId: "0f13a5da-412a-fbf7-c866-2048f3294f3d" },
      "app.pdb",
      ["/src/a.c", "/src/b.bin", "/src/missing.c"],
      (path) => contents[path] ?? null,
    );
    expect(result.fileCount).toBe(1);
    expect(Object.keys(unzipBundle(result.bundle)).toSorted()).toEqual([
      "files/src/a.c",
      "manifest.json",
    ]);
  });

  test("produces no bundle when no file is available", () => {
    const result = createSourceBundleFromPaths(
      { arch: "x86_64", debugId: "0f13a5da-412a-fbf7-c866-2048f3294f3d" },
      "app.pdb",
      ["/src/missing.c"],
      () => null,
    );
    expect(result.fileCount).toBe(0);
    expect(result.bundle).toBeNull();
  });
});

describe("listSources", () => {
  test("lists the source files an object references", () => {
    const info = listSources(toBytes(BREAKPAD_WITH_SOURCE));
    expect(info.objects).toHaveLength(1);

    const object = info.objects[0];
    expect(object?.debugId).toBe("0f13a5da-412a-fbf7-c866-2048f3294f3d");
    expect(object?.fileFormat).toBe("breakpad");
    expect(object?.hasDebugInfo).toBe(true);
    expect(object?.enumerationError).toBeNull();
    expect(object?.files).toHaveLength(1);

    const file = object?.files[0];
    expect(file?.path).toBe("/src/example.c");
    // Breakpad references files but embeds no source content.
    expect(file?.resolved).toBe(false);
    expect(file?.type).toBeNull();
  });

  test("returns an empty file list for an object with no referenced sources", () => {
    const info = listSources(toBytes(BREAKPAD_FIXTURE));
    expect(info.objects).toHaveLength(1);
    expect(info.objects[0]?.files).toHaveLength(0);
  });

  test("throws on unrecognized data", () => {
    expect(() => listSources(toBytes("not an object file"))).toThrow();
  });
});

describe("WASM handle cleanup", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  // Each ObjectFile and DebugSession keeps the file's bytes alive in WASM
  // memory. Finalizers never run inside the synchronous source-bundle loop of
  // `debug-file upload`, so a handle left for them to free pins every file
  // until the 4 GiB WASM heap runs out (`RuntimeError: unreachable`).
  const fat = () => new Uint8Array(watchFatMachO());
  const cases: [string, () => unknown][] = [
    ["parseDebugFile", () => parseDebugFile(fat())],
    ["splitDebugFile", () => splitDebugFile(fat())],
    ["extractEmbeddedPpdb", () => extractEmbeddedPpdb(fat())],
    ["createSourceBundle", () => createSourceBundle(fat(), "x", () => null)],
    [
      "createIl2cppLineMapping",
      () => createIl2cppLineMapping(fat(), () => null),
    ],
    ["listSources", () => listSources(fat())],
  ];

  test.each(cases)("%s frees every object it reads", (_name, run) => {
    const free = vi.spyOn(ObjectFile.prototype, "free");
    run();
    expect(free).toHaveBeenCalledTimes(2);
  });

  test("reports the first handle that fails to free, and frees the rest", () => {
    const failure = new Error("module trapped");
    const free = vi
      .spyOn(ObjectFile.prototype, "free")
      .mockImplementation(() => {
        throw failure;
      });
    parseDebugFile(fat());
    expect(free).toHaveBeenCalledTimes(2);
    expect(reportCliError).toHaveBeenCalledTimes(1);
    expect(reportCliError).toHaveBeenCalledWith(failure, {
      tags: { "dif.step": "free-handle" },
    });
  });

  test("listSources frees each debug session", () => {
    const free = vi.spyOn(DebugSession.prototype, "free");
    listSources(fat());
    expect(free).toHaveBeenCalledTimes(2);
  });
});

describe("recovery from a parser trap", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const fat = () => new Uint8Array(watchFatMachO());
  // 2 GiB is over wasm32's isize::MAX, so the WASM allocator aborts with a
  // trap. Node allocates the zeroed input lazily.
  const trapping = () => new Uint8Array(2 ** 31);

  test("replaces the WASM instance so later files still parse", () => {
    parseDebugFile(fat());
    const fromOldInstance = new Archive(fat());

    expect(() => parseDebugFile(trapping())).toThrow(
      expect.objectContaining({ name: "RuntimeError" }),
    );

    expect(() => fromOldInstance.fileFormat).toThrow(/stale object/);
    expect(parseDebugFile(fat()).objects).toHaveLength(2);
  });

  const trap = Object.assign(new Error("unreachable"), {
    name: "RuntimeError",
  });

  test("extractEmbeddedPpdb rethrows a trap even when freeing fails", () => {
    vi.spyOn(PeFile.prototype, "embeddedPpdb").mockImplementation(() => {
      throw trap;
    });
    vi.spyOn(PeFile.prototype, "free").mockImplementation(() => {
      throw new Error("attempted to take ownership of Rust value");
    });
    const managedPe = new Uint8Array(
      readFileSync(
        new URL("../../fixtures/dif/embedded-ppdb.dll", import.meta.url),
      ),
    );
    expect(() => extractEmbeddedPpdb(managedPe)).toThrow(trap);
  });

  test("listSources does not swallow a trap in one object", () => {
    vi.spyOn(ObjectFile.prototype, "debugSession").mockImplementation(() => {
      throw trap;
    });
    expect(() => listSources(fat())).toThrow(trap);
  });
});

describe("selectBundledObject", () => {
  test("prefers the first object that carries debug info", () => {
    const objects = [
      { hasDebugInfo: false, id: "a" },
      { hasDebugInfo: true, id: "b" },
      { hasDebugInfo: true, id: "c" },
    ];
    expect(selectBundledObject(objects)?.id).toBe("b");
  });

  test("falls back to the first object when none carry debug info", () => {
    const objects = [
      { hasDebugInfo: false, id: "a" },
      { hasDebugInfo: false, id: "b" },
    ];
    expect(selectBundledObject(objects)?.id).toBe("a");
  });

  test("returns undefined for an empty archive", () => {
    expect(selectBundledObject([])).toBeUndefined();
  });
});
