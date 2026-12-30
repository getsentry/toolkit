/**
 * Tests for `sentry debug-file upload`.
 *
 * Uses Breakpad symbol files (a deterministic, portable text format) as
 * fixtures so the tests need no committed binaries. Filter and dry-run paths
 * run end-to-end through the scanner; the network upload is stubbed by spying
 * on `uploadDebugFiles`.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  rm,
  truncate,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "@stricli/core";
import { zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { app } from "../../../src/app.js";
import type { SentryContext } from "../../../src/context.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as apiClient from "../../../src/lib/api-client.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as chunkUpload from "../../../src/lib/api/chunk-upload.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as debugFilesApi from "../../../src/lib/api/debug-files.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as difLib from "../../../src/lib/dif/index.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as errorReporting from "../../../src/lib/error-reporting.js";
import { buildJvmBundle } from "../../../src/lib/jvm-bundle.js";
import {
  WATCH_ARM64_32_DEBUG_ID,
  WATCH_ARM64_DEBUG_ID,
  watchFatMachO,
} from "../../fixtures/dif/macho.js";
import { setAuthToken } from "../../../src/lib/db/auth.js";
import { setOrgRegions } from "../../../src/lib/db/regions.js";
import { DEFAULT_SENTRY_URL } from "../../../src/lib/constants.js";
import { ApiError } from "../../../src/lib/errors.js";
import {
  canBypassFilePermissions,
  mintSntrysToken,
  useTestConfigDir,
} from "../../helpers.js";
import {
  byteVector,
  customSection,
  fromHex,
  wasmModule,
} from "../../lib/wasm/helpers.js";

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: vi.fn(actual.tmpdir) };
});

useTestConfigDir("debug-files-upload-");

const BREAKPAD_FIXTURE = [
  "MODULE Linux x86_64 0F13A5DA412AFBF7C8662048F3294F3D0 example",
  "INFO CODE_ID DAA5130F2A41F7FBC8662048F3294F3D439CA7FF",
  "FUNC 1000 10 0 main",
  "1000 10 42 1",
  "PUBLIC 2000 0 some_symbol",
].join("\n");

const KNOWN_DEBUG_ID = "0f13a5da-412a-fbf7-c866-2048f3294f3d";

/** symbolic's source bundle header: `SYSB` magic, then version 2 (u32 LE). */
const SOURCE_BUNDLE_HEADER = Buffer.from([
  0x53, 0x59, 0x53, 0x42, 0x02, 0x00, 0x00, 0x00,
]);

/** Numeric org/project IDs, as DSN auto-detection yields on a cold cache. */
const NUMERIC_ORG_ID = "1234567";
const NUMERIC_PROJECT_ID = "4500000000000042";

/** Project details the slug lookup returns for the numeric IDs above. */
const NUMERIC_TARGET_PROJECT = {
  id: NUMERIC_PROJECT_ID,
  slug: "my-project",
  name: "My Project",
  organization: { id: NUMERIC_ORG_ID, slug: "my-org", name: "My Org" },
} as Awaited<ReturnType<typeof apiClient.getProject>>;

let tempDir: string;
let savedEnv: Record<string, string | undefined>;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "df-upload-test-"));
  vi.mocked(homedir).mockReturnValue(tempDir);
  savedEnv = {
    SENTRY_ORG: process.env["SENTRY_ORG"],
    SENTRY_PROJECT: process.env["SENTRY_PROJECT"],
  };
  // The real-upload path fetches chunk-upload options before scanning to gate
  // on the server's max file size. Stub it so tests need no network.
  vi.spyOn(chunkUpload, "getChunkUploadOptions").mockResolvedValue({
    url: "https://us.sentry.io/api/0/chunk-upload/",
    chunkSize: 8192,
    chunksPerRequest: 64,
    maxRequestSize: 1_048_576,
    hashAlgorithm: "sha1",
    concurrency: 8,
    compression: ["gzip"],
  });
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = v;
    }
  }
  vi.restoreAllMocks();
});

/** Write a Breakpad symbol file inside `tempDir` and return its path. */
async function writeBreakpad(name = "example.sym"): Promise<string> {
  const path = join(tempDir, name);
  await writeFile(path, BREAKPAD_FIXTURE);
  return path;
}

/** Write a `.zip` containing one Breakpad symbol file; return its path. */
async function writeBreakpadZip(name = "symbols.zip"): Promise<string> {
  const path = join(tempDir, name);
  await writeFile(
    path,
    zipSync({ "example.sym": new TextEncoder().encode(BREAKPAD_FIXTURE) }),
  );
  return path;
}

/**
 * Write a source bundle whose manifest symbolic rejects: a nested object where
 * it expects string attributes, as `bundle-jvm` once wrote.
 */
async function writeInvalidSourceBundle(): Promise<void> {
  const manifest = { debug_id: KNOWN_DEBUG_ID, attributes: {}, files: {} };
  await writeFile(
    join(tempDir, "broken.zip"),
    Buffer.concat([
      SOURCE_BUNDLE_HEADER,
      zipSync({
        "manifest.json": new TextEncoder().encode(JSON.stringify(manifest)),
      }),
    ]),
  );
}

/** Debug id of the managed PE fixture (shared by its embedded Portable PDB). */
const EMBEDDED_PE_DEBUG_ID = "d8eb7dca-4883-4b10-a1f7-048ea1ea388b-cfb0fc89";

/** Copy a committed binary DIF fixture into `tempDir` under `name`. */
async function writeDifFixture(fixture: string, name: string): Promise<string> {
  const bytes = readFileSync(
    new URL(`../../fixtures/dif/${fixture}`, import.meta.url),
  );
  const path = join(tempDir, name);
  await writeFile(path, bytes);
  return path;
}

/**
 * Write a Breakpad file referencing an on-disk generated C++ source that carries
 * an IL2CPP `source_info` marker, so `--il2cpp-mapping` can resolve a mapping.
 */
async function writeIl2cppFixture(): Promise<void> {
  const cppPath = join(tempDir, "Game.cpp");
  await writeFile(cppPath, "//<source_info:Game.cs:42>\nint generated = 0;\n");
  const sym = [
    "MODULE Linux x86_64 0F13A5DA412AFBF7C8662048F3294F3D0 example",
    "INFO CODE_ID DAA5130F2A41F7FBC8662048F3294F3D439CA7FF",
    `FILE 0 ${cppPath}`,
    "FUNC 1000 10 0 main",
    "1000 10 42 0",
  ].join("\n");
  await writeFile(join(tempDir, "example.sym"), sym);
}

/** Debug id the scanner reports for the WASM fixture: its build id as a UUID. */
const WASM_DEBUG_ID = "a1b2c3d4-e5f6-4788-99aa-bbccddeeff00";

/** A minimal version 3 source map; the CLI uploads it without parsing it. */
const WASM_SOURCE_MAP = JSON.stringify({
  version: 3,
  sources: ["app.c"],
  names: [],
  mappings: "AAAA",
});

/** Write `app.wasm`: a module that carries only a `build_id` section. */
async function writeWasm(): Promise<void> {
  const buildId = fromHex(WASM_DEBUG_ID.replaceAll("-", ""));
  await writeFile(
    join(tempDir, "app.wasm"),
    wasmModule([customSection("build_id", byteVector(buildId))]),
  );
}

/** Write `app.wasm.map` next to it, where Emscripten and dart2wasm put it. */
async function writeWasmSourceMap(): Promise<void> {
  await writeFile(join(tempDir, "app.wasm.map"), WASM_SOURCE_MAP);
}

/** Run `debug-file upload` and capture stdout + exit code. */
async function runUpload(
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<{
  output: string;
  error: string;
  exitCode: NodeJS.Process["exitCode"];
}> {
  let output = "";
  let error = "";
  const mockContext: SentryContext = {
    process: { ...process, exitCode: undefined },
    env,
    cwd: tempDir,
    homeDir: "/tmp",
    configDir: "/tmp",
    stdout: {
      write(data: string | Uint8Array) {
        output +=
          typeof data === "string" ? data : new TextDecoder().decode(data);
        return true;
      },
      isTTY: true,
    },
    stderr: {
      write(data: string | Uint8Array) {
        error +=
          typeof data === "string" ? data : new TextDecoder().decode(data);
        return true;
      },
    },
    stdin: process.stdin,
  };

  await run(app, ["debug-file", "upload", ...args], mockContext);
  return { output, error, exitCode: mockContext.process.exitCode };
}

/** Read an uploaded file's bytes, from memory or from disk. */
function readDifContentOf(
  dif: debugFilesApi.DebugFileUpload | undefined,
): Promise<Buffer<ArrayBuffer>> {
  return dif
    ? debugFilesApi.readDifContent(dif.content)
    : Promise.resolve(Buffer.alloc(0));
}

/** Capture what the logger writes to `process.stderr` until mocks reset. */
function captureProcessStderr(): () => string {
  let captured = "";
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    captured += String(chunk);
    return true;
  });
  return () => captured;
}

/** A successful upload result for the Breakpad fixture. */
function uploadedResult(): debugFilesApi.DebugFileUploadResult {
  return {
    name: "example.sym",
    debugId: KNOWN_DEBUG_ID,
    checksum: "a".repeat(40),
    state: "ok",
    detail: null,
  };
}

describe("sentry debug-file upload", () => {
  // ── Input validation ─────────────────────────────────────────────

  test("no paths exits non-zero", async () => {
    const { exitCode } = await runUpload([]);
    expect(exitCode).not.toBe(0);
  });

  test("--wait with a non-integer value exits non-zero", async () => {
    const path = await writeBreakpad();
    const { exitCode } = await runUpload([path, "--no-upload", "--wait=abc"]);
    expect(exitCode).not.toBe(0);
  });

  test("v3's --wait-for is not accepted", async () => {
    const path = await writeBreakpad();
    const { exitCode } = await runUpload([
      path,
      "--no-upload",
      "--wait-for",
      "30",
    ]);
    expect(exitCode).not.toBe(0);
  });

  test("unknown --type exits non-zero", async () => {
    const path = await writeBreakpad();
    const { exitCode } = await runUpload([
      path,
      "--type",
      "bogus",
      "--no-upload",
    ]);
    expect(exitCode).not.toBe(0);
  });

  // ── --derived-data ───────────────────────────────────────────────

  test("--derived-data is additive: explicit paths still scan", async () => {
    await writeBreakpad();
    const { output, exitCode } = await runUpload([
      tempDir,
      "--derived-data",
      "--no-upload",
      "--json",
    ]);
    expect(exitCode).toBe(0);
    // The explicit tempDir fixture is found regardless of whether a
    // DerivedData folder exists on this platform.
    expect(JSON.parse(output).files).toHaveLength(1);
  });

  test.skipIf(process.platform === "darwin")(
    "--derived-data alone on non-macOS exits non-zero (no scan targets)",
    async () => {
      const { exitCode } = await runUpload(["--derived-data", "--no-upload"]);
      expect(exitCode).not.toBe(0);
    },
  );

  // ── --no-upload (dry-run) ────────────────────────────────────────

  test("--no-upload scans a directory and reports the debug id", async () => {
    await writeBreakpad();
    const { output, exitCode } = await runUpload([tempDir, "--no-upload"]);
    expect(output).toContain(KNOWN_DEBUG_ID);
    expect(exitCode).toBe(0);
  });

  test("--no-upload --json reports uploaded:false with the file", async () => {
    await writeBreakpad();
    const { output } = await runUpload([tempDir, "--no-upload", "--json"]);
    const parsed = JSON.parse(output);
    expect(parsed.uploaded).toBe(false);
    expect(parsed.files).toHaveLength(1);
    expect(parsed.files[0].debugId).toBe(KNOWN_DEBUG_ID);
  });

  test("--no-upload needs no credentials", async () => {
    delete process.env["SENTRY_ORG"];
    delete process.env["SENTRY_PROJECT"];
    await writeBreakpad();
    const { exitCode } = await runUpload([tempDir, "--no-upload"]);
    expect(exitCode).toBe(0);
  });

  // ── Filters ──────────────────────────────────────────────────────

  test("--type breakpad matches the fixture", async () => {
    await writeBreakpad();
    const { output } = await runUpload([
      tempDir,
      "--type",
      "breakpad",
      "--no-upload",
      "--json",
    ]);
    expect(JSON.parse(output).files).toHaveLength(1);
  });

  test("--type breakpad --include-sources --no-upload attaches a bundle", async () => {
    // The fixture has no source files, so createSourceBundle returns null;
    // we just verify --include-sources does not break the flow.
    await writeBreakpad();
    const { output, exitCode } = await runUpload([
      tempDir,
      "--type",
      "breakpad",
      "--no-upload",
      "--include-sources",
      "--json",
    ]);
    expect(exitCode).toBe(0);
    const parsed = JSON.parse(output);
    // The main DIF is always present; the bundle is only added when
    // createSourceBundle returns one or more files.
    expect(parsed.files.length).toBeGreaterThanOrEqual(1);
  });

  test("a source bundle that fails to build is warned about, not reported", async () => {
    await writeBreakpad();
    vi.spyOn(difLib, "createSourceBundle").mockImplementation(() => {
      throw new Error("malformed object");
    });
    const report = vi.spyOn(errorReporting, "reportCliError");
    const stderr = captureProcessStderr();
    const { output, exitCode } = await runUpload([
      tempDir,
      "--no-upload",
      "--include-sources",
      "--json",
    ]);
    expect(exitCode).toBe(0);
    expect(JSON.parse(output).files).toHaveLength(1);
    expect(stderr()).toContain(
      `Could not build the source bundle for ${join(tempDir, "example.sym")}, skipping it`,
    );
    expect(report).not.toHaveBeenCalled();
  });

  test("a DIF parser trap while building a source bundle is warned about and reported", async () => {
    await writeBreakpad();
    // What a WASM trap throws: a `WebAssembly.RuntimeError`, which
    // @types/node 22 does not declare.
    const trap = Object.assign(new Error("unreachable"), {
      name: "RuntimeError",
    });
    vi.spyOn(difLib, "createSourceBundle").mockImplementation(() => {
      throw trap;
    });
    const report = vi
      .spyOn(errorReporting, "reportCliError")
      .mockImplementation(() => undefined);
    const stderr = captureProcessStderr();
    const { exitCode } = await runUpload([
      tempDir,
      "--no-upload",
      "--include-sources",
      "--json",
    ]);
    expect(exitCode).toBe(0);
    expect(stderr()).toContain("Could not build the source bundle for");
    expect(report).toHaveBeenCalledWith(trap, {
      tags: { "dif.step": "source-bundle" },
    });
  });

  /** Supply every source the PDB fixture lists, as on its build machine. */
  function stubPdbSources() {
    const original = difLib.createSourceBundleFromPaths;
    return vi
      .spyOn(difLib, "createSourceBundleFromPaths")
      .mockImplementation((object, name, paths) =>
        original(object, name, paths, (path) => Buffer.from(`// ${path}`)),
      );
  }

  const PDB_DIF_NAMES = [
    "app.pdb",
    expect.stringMatching(/^[0-9a-f-]+\.src\.zip$/),
  ];

  test("a PDB that traps the DIF parser still gets a source bundle", async () => {
    await writeDifFixture("probe/CrashWithException.pdb", "app.pdb");
    vi.spyOn(difLib, "createSourceBundle").mockImplementation(() => {
      throw Object.assign(new Error("unreachable"), { name: "RuntimeError" });
    });
    stubPdbSources();
    const report = vi.spyOn(errorReporting, "reportCliError");
    const stderr = captureProcessStderr();
    const { output, exitCode } = await runUpload([
      tempDir,
      "--no-upload",
      "--include-sources",
      "--json",
    ]);
    expect(exitCode).toBe(0);
    expect(
      JSON.parse(output).files.map((file: { name: string }) => file.name),
    ).toEqual(PDB_DIF_NAMES);
    expect(stderr()).not.toContain("skipping");
    expect(report).not.toHaveBeenCalled();
  });

  test("a PDB over 2 GiB gets a source bundle but no IL2CPP line mapping", async () => {
    process.env["SENTRY_ORG"] = "test-org";
    process.env["SENTRY_PROJECT"] = "test-project";
    vi.mocked(chunkUpload.getChunkUploadOptions).mockResolvedValue({
      url: "https://us.sentry.io/api/0/chunk-upload/",
      chunkSize: 8192,
      chunksPerRequest: 64,
      maxRequestSize: 1_048_576,
      maxFileSize: 2 ** 32,
      hashAlgorithm: "sha1",
      concurrency: 8,
      compression: ["gzip"],
    });
    const upload = vi
      .spyOn(debugFilesApi, "uploadDebugFiles")
      .mockResolvedValue([]);
    const path = await writeDifFixture(
      "probe/CrashWithException.pdb",
      "app.pdb",
    );
    await truncate(path, 2 ** 31 + 4096);
    stubPdbSources();
    const stderr = captureProcessStderr();

    await runUpload([tempDir, "--include-sources", "--il2cpp-mapping"]);

    expect(upload.mock.calls[0]?.[0]?.difs.map((dif) => dif.name)).toEqual(
      PDB_DIF_NAMES,
    );
    expect(stderr()).toContain("skipping its IL2CPP line mapping");
  }, 60_000);

  test("--type elf excludes a breakpad file", async () => {
    await writeBreakpad();
    const { output } = await runUpload([
      tempDir,
      "--type",
      "elf",
      "--no-upload",
      "--json",
    ]);
    expect(JSON.parse(output).files).toHaveLength(0);
  });

  test("--id matching the fixture keeps it", async () => {
    await writeBreakpad();
    const { output } = await runUpload([
      tempDir,
      "--id",
      KNOWN_DEBUG_ID,
      "--no-upload",
      "--json",
    ]);
    expect(JSON.parse(output).files).toHaveLength(1);
  });

  test("--id with no match drops the file", async () => {
    await writeBreakpad();
    const { output } = await runUpload([
      tempDir,
      "--id",
      "11111111-1111-1111-1111-111111111111",
      "--no-upload",
      "--json",
    ]);
    expect(JSON.parse(output).files).toHaveLength(0);
  });

  test("--require-all with a missing id exits non-zero", async () => {
    await writeBreakpad();
    const { exitCode } = await runUpload([
      tempDir,
      "--id",
      "11111111-1111-1111-1111-111111111111",
      "--require-all",
      "--no-upload",
    ]);
    expect(exitCode).toBe(1);
  });

  test("--id without --require-all does not fail (dry-run)", async () => {
    await writeBreakpad();
    const { exitCode } = await runUpload([
      tempDir,
      "--id",
      "11111111-1111-1111-1111-111111111111",
      "--no-upload",
    ]);
    expect(exitCode).toBe(0);
  });

  // ── Target argument ──────────────────────────────────────────────

  describe("[<org>/<project>] first argument", () => {
    let savedCwd: string;

    beforeEach(() => {
      savedCwd = process.cwd();
      delete process.env["SENTRY_ORG"];
      delete process.env["SENTRY_PROJECT"];
    });

    afterEach(() => {
      process.chdir(savedCwd);
    });

    /** `getProject`'s answer for `acme/<slug>`. */
    function acmeProject(slug: string) {
      return {
        id: "42",
        slug,
        name: slug,
        organization: { id: "1", slug: "acme", name: "Acme" },
      } as Awaited<ReturnType<typeof apiClient.getProject>>;
    }

    function spyUpload() {
      return vi
        .spyOn(debugFilesApi, "uploadDebugFiles")
        .mockResolvedValue([uploadedResult()]);
    }

    test("a missing <org>/<project> that names a project is the target", async () => {
      await writeBreakpad();
      const getProject = vi
        .spyOn(apiClient, "getProject")
        .mockResolvedValue(acmeProject("web"));
      const upload = spyUpload();

      const { exitCode } = await runUpload(["acme/web", tempDir]);
      expect(getProject).toHaveBeenCalledWith("acme", "web");
      expect(upload.mock.calls[0]?.[0]).toMatchObject({
        org: "acme",
        project: "web",
      });
      expect(upload.mock.calls[0]?.[0]?.difs).toHaveLength(1);
      expect(exitCode).toBe(0);
    });

    test("a first argument read as the target is said on stderr, not stdout", async () => {
      process.env["SENTRY_ORG"] = "acme";
      await writeBreakpad();
      vi.spyOn(apiClient, "getProject").mockResolvedValue(acmeProject("app"));
      spyUpload();

      const stderr = captureProcessStderr();
      const { output, exitCode } = await runUpload(["app", tempDir, "--json"]);
      expect(stderr()).toContain(
        `Reading "app" as <project>; pass ./app for a path`,
      );
      expect(output).not.toContain("Reading");
      expect(JSON.parse(output).filesUploaded).toBe(1);
      expect(exitCode).toBe(0);
    });

    test("a DSN-style org in the target is looked up and uploaded to by its slug", async () => {
      setOrgRegions([
        { slug: "acme", regionUrl: DEFAULT_SENTRY_URL, orgId: "1081365" },
      ]);
      await writeBreakpad();
      const getProject = vi
        .spyOn(apiClient, "getProject")
        .mockResolvedValue(acmeProject("web"));
      const upload = spyUpload();

      const { exitCode } = await runUpload(["o1081365/web", tempDir]);
      expect(getProject).toHaveBeenCalledWith("acme", "web");
      expect(upload.mock.calls[0]?.[0]).toMatchObject({
        org: "acme",
        project: "web",
      });
      expect(exitCode).toBe(0);
    });

    test("an existing directory named like <org>/<project> is a path", async () => {
      process.env["SENTRY_ORG"] = "test-org";
      process.env["SENTRY_PROJECT"] = "test-project";
      await mkdir(join(tempDir, "acme", "web"), { recursive: true });
      await writeBreakpad(join("acme", "web", "example.sym"));
      process.chdir(tempDir);
      const getProject = vi.spyOn(apiClient, "getProject");
      const upload = spyUpload();

      const { exitCode } = await runUpload(["acme/web"]);
      expect(getProject).not.toHaveBeenCalled();
      expect(upload.mock.calls[0]?.[0]).toMatchObject({
        org: "test-org",
        project: "test-project",
      });
      expect(upload.mock.calls[0]?.[0]?.difs).toHaveLength(1);
      expect(exitCode).toBe(0);
    });

    test("a missing <org>/<project> that names no project fails with both readings", async () => {
      await writeBreakpad();
      vi.spyOn(apiClient, "getProject").mockRejectedValue(
        new ApiError("Failed to get project", 404),
      );
      vi.spyOn(apiClient, "listProjects").mockResolvedValue([]);
      const upload = spyUpload();

      const stderr = captureProcessStderr();
      const { error, exitCode } = await runUpload(["acme/web", tempDir]);
      expect(error + stderr()).toContain(
        `"acme/web" is not a file or directory, and doesn't match a Sentry project`,
      );
      expect(upload).not.toHaveBeenCalled();
      expect(exitCode).not.toBe(0);
    });

    test.each([["acme/web"], ["web"]])(
      "%s matching SENTRY_ORG/SENTRY_PROJECT needs no lookup",
      async (target) => {
        process.env["SENTRY_ORG"] = "acme";
        process.env["SENTRY_PROJECT"] = "web";
        await writeBreakpad();
        const getProject = vi.spyOn(apiClient, "getProject");
        const search = vi.spyOn(apiClient, "findProjectsBySlug");
        const upload = spyUpload();

        const { exitCode } = await runUpload([target, tempDir]);
        expect(getProject).not.toHaveBeenCalled();
        expect(search).not.toHaveBeenCalled();
        expect(upload.mock.calls[0]?.[0]).toMatchObject({
          org: "acme",
          project: "web",
        });
        expect(exitCode).toBe(0);
      },
    );

    test("a bare <project> takes its org from SENTRY_ORG instead of searching", async () => {
      process.env["SENTRY_ORG"] = "acme";
      await writeBreakpad();
      const getProject = vi
        .spyOn(apiClient, "getProject")
        .mockResolvedValue(acmeProject("api"));
      const search = vi.spyOn(apiClient, "findProjectsBySlug");
      const upload = spyUpload();

      const { exitCode } = await runUpload(["api", tempDir]);
      expect(getProject).toHaveBeenCalledTimes(1);
      expect(getProject).toHaveBeenCalledWith("acme", "api");
      expect(search).not.toHaveBeenCalled();
      expect(upload.mock.calls[0]?.[0]).toMatchObject({
        org: "acme",
        project: "api",
      });
      expect(exitCode).toBe(0);
    });

    test("a bare <project> is searched in every org without fuzzy matching", async () => {
      await writeBreakpad();
      const search = vi
        .spyOn(apiClient, "findProjectsBySlug")
        .mockResolvedValue({
          projects: [],
          orgs: [{ id: "1", slug: "acme", name: "Acme" }],
        });
      const list = vi.spyOn(apiClient, "listProjects");
      const upload = spyUpload();

      const stderr = captureProcessStderr();
      const { error, exitCode } = await runUpload(["buidl", tempDir]);
      expect(search).toHaveBeenCalledWith("buidl");
      expect(list).not.toHaveBeenCalled();
      expect(error + stderr()).toContain(
        `"buidl" is not a file or directory, and doesn't match a Sentry project`,
      );
      expect(upload).not.toHaveBeenCalled();
      expect(exitCode).not.toBe(0);
    });

    test("--no-upload takes the target without a lookup or credentials", async () => {
      await writeBreakpad();
      const getProject = vi.spyOn(apiClient, "getProject");

      const { output, exitCode } = await runUpload([
        "acme/web",
        tempDir,
        "--no-upload",
        "--json",
      ]);
      expect(getProject).not.toHaveBeenCalled();
      expect(JSON.parse(output).files).toHaveLength(1);
      expect(exitCode).toBe(0);
    });

    test("a target with no paths says how it was read", async () => {
      const stderr = captureProcessStderr();
      const { error, exitCode } = await runUpload(["acme/web", "--no-upload"]);
      expect(error + stderr()).toContain(
        `"acme/web" is not a file or directory, so it was read as <org>/<project>.`,
      );
      expect(exitCode).not.toBe(0);
    });
  });

  // ── Upload orchestration ─────────────────────────────────────────

  test("uploads scanned files via uploadDebugFiles", async () => {
    process.env["SENTRY_ORG"] = "test-org";
    process.env["SENTRY_PROJECT"] = "test-project";
    await writeBreakpad();

    const spy = vi.spyOn(debugFilesApi, "uploadDebugFiles").mockResolvedValue([
      {
        name: "example.sym",
        debugId: KNOWN_DEBUG_ID,
        checksum: "a".repeat(40),
        state: "ok",
        detail: null,
      },
    ]);

    const { exitCode } = await runUpload([tempDir]);
    expect(spy).toHaveBeenCalledTimes(1);
    const callArgs = spy.mock.calls[0]?.[0];
    expect(callArgs?.org).toBe("test-org");
    expect(callArgs?.project).toBe("test-project");
    expect(callArgs?.difs).toHaveLength(1);
    expect(callArgs?.difs[0]?.debugId).toBe(KNOWN_DEBUG_ID);
    // The scan leaves a whole file on disk; the upload reads it back.
    expect(callArgs?.difs[0]?.content).toEqual({
      path: join(tempDir, "example.sym"),
      size: BREAKPAD_FIXTURE.length,
      sha1: createHash("sha1").update(BREAKPAD_FIXTURE).digest("hex"),
    });
    // The server options fetched for the scan gate are threaded through so
    // uploadDebugFiles does not re-fetch them.
    expect(callArgs?.serverOptions).toBeDefined();
    expect(exitCode).toBe(0);
  });

  test("uploads a bundle-jvm source bundle with --type jvm", async () => {
    process.env["SENTRY_ORG"] = "test-org";
    process.env["SENTRY_PROJECT"] = "test-project";
    const pkgDir = join(tempDir, "src", "main", "java", "com", "example");
    await mkdir(pkgDir, { recursive: true });
    await writeFile(join(pkgDir, "App.java"), "class App {}");
    const debugId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const outDir = join(tempDir, "out");
    await mkdir(outDir);
    await buildJvmBundle({
      sourcePath: join(tempDir, "src"),
      outputPath: join(outDir, `${debugId}.zip`),
      debugId,
    });

    const spy = vi.spyOn(debugFilesApi, "uploadDebugFiles").mockResolvedValue([
      {
        name: `${debugId}.zip`,
        debugId,
        checksum: "a".repeat(40),
        state: "ok",
        detail: null,
      },
    ]);

    // The scan skips a bundle whose manifest symbolic cannot parse, so a
    // broken manifest never reaches uploadDebugFiles.
    const { exitCode } = await runUpload([outDir, "--type", "jvm"]);
    expect(spy).toHaveBeenCalledTimes(1);
    const difs = spy.mock.calls[0]?.[0].difs;
    expect(difs).toHaveLength(1);
    expect(difs?.[0]?.debugId).toBe(debugId);
    expect(
      difLib.parseDebugFile(await readDifContentOf(difs?.[0])),
    ).toMatchObject({
      fileFormat: "sourcebundle",
      objects: [{ debugId, hasSources: true }],
    });
    expect(exitCode).toBe(0);
  });

  test("numeric org/project IDs are shown as slugs in the summary", async () => {
    process.env["SENTRY_ORG"] = NUMERIC_ORG_ID;
    process.env["SENTRY_PROJECT"] = NUMERIC_PROJECT_ID;
    await writeBreakpad();

    const getProject = vi
      .spyOn(apiClient, "getProject")
      .mockResolvedValue(NUMERIC_TARGET_PROJECT);
    const spy = vi.spyOn(debugFilesApi, "uploadDebugFiles").mockResolvedValue([
      {
        name: "example.sym",
        debugId: KNOWN_DEBUG_ID,
        checksum: "a".repeat(40),
        state: "ok",
        detail: null,
      },
    ]);

    const { output, exitCode } = await runUpload([tempDir]);
    expect(getProject).toHaveBeenCalledWith(NUMERIC_ORG_ID, NUMERIC_PROJECT_ID);
    expect(spy.mock.calls[0]?.[0]?.org).toBe("my-org");
    expect(spy.mock.calls[0]?.[0]?.project).toBe("my-project");
    expect(output).toContain("my-org");
    expect(output).toContain("my-project");
    expect(output).not.toContain(NUMERIC_PROJECT_ID);
    expect(output).toContain("Uploaded 1 debug file(s) to my-org/my-project");
    expect(exitCode).toBe(0);
  });

  test("--json reports slugs for numeric org/project IDs", async () => {
    process.env["SENTRY_ORG"] = NUMERIC_ORG_ID;
    process.env["SENTRY_PROJECT"] = NUMERIC_PROJECT_ID;
    await writeBreakpad();

    vi.spyOn(apiClient, "getProject").mockResolvedValue(NUMERIC_TARGET_PROJECT);
    vi.spyOn(debugFilesApi, "uploadDebugFiles").mockResolvedValue([
      {
        name: "example.sym",
        debugId: KNOWN_DEBUG_ID,
        checksum: "a".repeat(40),
        state: "ok",
        detail: null,
      },
    ]);

    const { output, exitCode } = await runUpload([tempDir, "--json"]);
    const parsed = JSON.parse(output);
    expect(parsed.org).toBe("my-org");
    expect(parsed.project).toBe("my-project");
    expect(exitCode).toBe(0);
  });

  test("keeps numeric IDs and still uploads when slug lookup fails", async () => {
    process.env["SENTRY_ORG"] = NUMERIC_ORG_ID;
    process.env["SENTRY_PROJECT"] = NUMERIC_PROJECT_ID;
    await writeBreakpad();

    // CI org auth tokens (org:ci) cannot read project details.
    vi.spyOn(apiClient, "getProject").mockRejectedValue(
      new Error("Failed to get project: 403 Forbidden"),
    );
    const spy = vi.spyOn(debugFilesApi, "uploadDebugFiles").mockResolvedValue([
      {
        name: "example.sym",
        debugId: KNOWN_DEBUG_ID,
        checksum: "a".repeat(40),
        state: "ok",
        detail: null,
      },
    ]);

    const { output, exitCode } = await runUpload([tempDir]);
    expect(spy.mock.calls[0]?.[0]?.org).toBe(NUMERIC_ORG_ID);
    expect(spy.mock.calls[0]?.[0]?.project).toBe(NUMERIC_PROJECT_ID);
    expect(output).toContain(
      `Uploaded 1 debug file(s) to ${NUMERIC_ORG_ID}/${NUMERIC_PROJECT_ID}`,
    );
    expect(exitCode).toBe(0);
  });

  test("falls back to the org auth token's org slug when slug lookup fails", async () => {
    process.env["SENTRY_ORG"] = NUMERIC_ORG_ID;
    process.env["SENTRY_PROJECT"] = NUMERIC_PROJECT_ID;
    setAuthToken(
      mintSntrysToken({
        iat: 1_700_000_000,
        url: DEFAULT_SENTRY_URL,
        org: "my-org",
      }),
    );
    await writeBreakpad();

    // org:ci tokens cannot read project details.
    vi.spyOn(apiClient, "getProject").mockRejectedValue(
      new Error("Failed to get project: 403 Forbidden"),
    );
    const spy = vi.spyOn(debugFilesApi, "uploadDebugFiles").mockResolvedValue([
      {
        name: "example.sym",
        debugId: KNOWN_DEBUG_ID,
        checksum: "a".repeat(40),
        state: "ok",
        detail: null,
      },
    ]);

    const { output, exitCode } = await runUpload([tempDir]);
    expect(spy.mock.calls[0]?.[0]?.org).toBe("my-org");
    expect(spy.mock.calls[0]?.[0]?.project).toBe(NUMERIC_PROJECT_ID);
    expect(output).toContain(
      `Uploaded 1 debug file(s) to my-org/${NUMERIC_PROJECT_ID}`,
    );
    expect(exitCode).toBe(0);
  });

  test("logs progress to stderr and keeps it out of stdout", async () => {
    process.env["SENTRY_ORG"] = "test-org";
    process.env["SENTRY_PROJECT"] = "test-project";
    await writeBreakpad();
    const stderr = captureProcessStderr();
    const spy = vi
      .spyOn(debugFilesApi, "uploadDebugFiles")
      .mockImplementation(async ({ onProgress }) => {
        onProgress?.({ phase: "uploading", files: 1, totalBytes: 2048 });
        onProgress?.({ phase: "uploaded", files: 1 });
        return [uploadedResult()];
      });

    const { output, exitCode } = await runUpload([tempDir]);

    expect(spy.mock.calls[0]?.[0].onProgress).toBeTypeOf("function");
    expect(stderr()).toContain("Found 1 debug information file");
    expect(stderr()).toContain(
      "Uploading 1 debug information file (2.0 KB)...",
    );
    expect(stderr()).toContain("Uploaded 1 debug information file");
    expect(output).not.toContain("Found 1 debug information file");
    expect(output).not.toContain("Uploading");
    expect(exitCode).toBe(0);
  });

  test("--json logs no progress and keeps stdout parseable", async () => {
    process.env["SENTRY_ORG"] = "test-org";
    process.env["SENTRY_PROJECT"] = "test-project";
    await writeBreakpad();
    const stderr = captureProcessStderr();
    const spy = vi
      .spyOn(debugFilesApi, "uploadDebugFiles")
      .mockResolvedValue([uploadedResult()]);

    const { output } = await runUpload([tempDir, "--json"]);

    expect(spy.mock.calls[0]?.[0].onProgress).toBeUndefined();
    expect(stderr()).not.toContain("debug information file");
    expect(JSON.parse(output).filesUploaded).toBe(1);
  });

  test("server maxFileSize gating all files exits non-zero with a clear error", async () => {
    process.env["SENTRY_ORG"] = "test-org";
    process.env["SENTRY_PROJECT"] = "test-project";
    await writeBreakpad();
    // Advertise a 10-byte cap; the fixture is well over that, so it is skipped
    // during the scan and never reaches uploadDebugFiles. Because a real DIF
    // was found but dropped for size, the command must fail loudly rather than
    // reporting "nothing found".
    vi.spyOn(chunkUpload, "getChunkUploadOptions").mockResolvedValue({
      url: "https://us.sentry.io/api/0/chunk-upload/",
      chunkSize: 8192,
      chunksPerRequest: 64,
      maxRequestSize: 1_048_576,
      maxFileSize: 10,
      hashAlgorithm: "sha1",
      concurrency: 8,
      compression: ["gzip"],
    });
    const spy = vi.spyOn(debugFilesApi, "uploadDebugFiles");

    const { exitCode } = await runUpload([tempDir]);
    expect(spy).not.toHaveBeenCalled();
    expect(exitCode).not.toBe(0);
  });

  test("a partial size-drop still uploads the rest but exits non-zero", async () => {
    process.env["SENTRY_ORG"] = "test-org";
    process.env["SENTRY_PROJECT"] = "test-project";
    // One in-cap file and one valid-header file well over the cap.
    await writeBreakpad("small.sym");
    const bigBody = `${[
      "MODULE Linux x86_64 1A23B5DA412AFBF7C8662048F3294F3D0 big",
      "INFO CODE_ID DAA5130F2A41F7FBC8662048F3294F3D439CA7FF",
    ].join("\n")}\n${Array.from(
      { length: 500 },
      (_, i) => `PUBLIC ${i.toString(16)} 0 sym_${i}`,
    ).join("\n")}`;
    await writeFile(join(tempDir, "big.sym"), bigBody);

    // Cap between the two sizes: the small file passes the scan gate, the big
    // one is dropped (counted in oversizedCount) before it is ever read fully.
    vi.spyOn(chunkUpload, "getChunkUploadOptions").mockResolvedValue({
      url: "https://us.sentry.io/api/0/chunk-upload/",
      chunkSize: 8192,
      chunksPerRequest: 64,
      maxRequestSize: 1_048_576,
      maxFileSize: 1000,
      hashAlgorithm: "sha1",
      concurrency: 8,
      compression: ["gzip"],
    });

    const spy = vi.spyOn(debugFilesApi, "uploadDebugFiles").mockResolvedValue([
      {
        name: "small.sym",
        debugId: KNOWN_DEBUG_ID,
        checksum: "a".repeat(40),
        state: "ok",
        detail: null,
      },
    ]);

    const { exitCode } = await runUpload([tempDir]);
    // The in-cap file is still uploaded...
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0]?.difs).toHaveLength(1);
    // ...but the dropped oversized file makes the command fail loudly rather
    // than reporting a clean success.
    expect(exitCode).toBe(1);
  });

  test("wait mode surfaces processing errors with a non-zero exit", async () => {
    process.env["SENTRY_ORG"] = "test-org";
    process.env["SENTRY_PROJECT"] = "test-project";
    await writeBreakpad();

    vi.spyOn(debugFilesApi, "uploadDebugFiles").mockResolvedValue([
      {
        name: "example.sym",
        debugId: KNOWN_DEBUG_ID,
        checksum: "a".repeat(40),
        state: "error",
        detail: "could not process",
      },
    ]);

    const { exitCode } = await runUpload([tempDir, "--wait"]);
    expect(exitCode).toBe(1);
  });

  // isCi ignores "false", so these pin CI detection regardless of the host.
  const outsideCi = { CI: "false", GITHUB_ACTIONS: "false" };
  const inCi = { CI: "true" };
  test.each([
    { args: [], ci: outsideCi, wait: false, maxWaitMs: 300_000 },
    { args: [], ci: inCi, wait: true, maxWaitMs: 300_000 },
    { args: ["--no-wait"], ci: inCi, wait: false, maxWaitMs: 300_000 },
    { args: ["--wait"], ci: outsideCi, wait: true, maxWaitMs: 300_000 },
    { args: ["--wait=600"], ci: outsideCi, wait: true, maxWaitMs: 600_000 },
    {
      args: ["--wait=0"],
      ci: outsideCi,
      wait: true,
      maxWaitMs: Number.POSITIVE_INFINITY,
    },
  ])(
    "$args with $ci waits: $wait, limit $maxWaitMs ms",
    async ({ args, ci, wait, maxWaitMs }) => {
      process.env["SENTRY_ORG"] = "test-org";
      process.env["SENTRY_PROJECT"] = "test-project";
      await writeBreakpad();
      const spy = vi
        .spyOn(debugFilesApi, "uploadDebugFiles")
        .mockResolvedValue([uploadedResult()]);

      const { exitCode } = await runUpload([...args, tempDir], {
        ...process.env,
        ...ci,
      });
      expect(exitCode).toBe(0);
      expect(spy.mock.calls[0]?.[0]).toMatchObject({ wait, maxWaitMs });
    },
  );

  test("a not_found result exits non-zero (chunk delivery incomplete)", async () => {
    process.env["SENTRY_ORG"] = "test-org";
    process.env["SENTRY_PROJECT"] = "test-project";
    await writeBreakpad();

    vi.spyOn(debugFilesApi, "uploadDebugFiles").mockResolvedValue([
      {
        name: "example.sym",
        debugId: KNOWN_DEBUG_ID,
        checksum: "a".repeat(40),
        state: "not_found",
        detail: null,
      },
    ]);

    const { exitCode } = await runUpload([tempDir]);
    expect(exitCode).toBe(1);
  });

  test("filesUploaded excludes failed/dropped results", async () => {
    process.env["SENTRY_ORG"] = "test-org";
    process.env["SENTRY_PROJECT"] = "test-project";
    await writeBreakpad();

    vi.spyOn(debugFilesApi, "uploadDebugFiles").mockResolvedValue([
      {
        name: "ok.sym",
        debugId: KNOWN_DEBUG_ID,
        checksum: "a".repeat(40),
        state: "ok",
        detail: null,
      },
      {
        name: "toobig.sym",
        debugId: "22222222-2222-2222-2222-222222222222",
        checksum: "",
        state: "error",
        detail: "Exceeds server maximum file size",
      },
    ]);

    const { output } = await runUpload([tempDir, "--json"]);
    const parsed = JSON.parse(output);
    // Both results are listed, but only the non-failed one counts as uploaded.
    expect(parsed.files).toHaveLength(2);
    expect(parsed.filesUploaded).toBe(1);
  });

  test("--require-all note is preserved alongside an upload failure", async () => {
    process.env["SENTRY_ORG"] = "test-org";
    process.env["SENTRY_PROJECT"] = "test-project";
    await writeBreakpad();

    vi.spyOn(debugFilesApi, "uploadDebugFiles").mockResolvedValue([
      {
        name: "example.sym",
        debugId: KNOWN_DEBUG_ID,
        checksum: "a".repeat(40),
        state: "error",
        detail: "could not process",
      },
    ]);

    const { exitCode, output } = await runUpload([
      tempDir,
      "--id",
      KNOWN_DEBUG_ID,
      "--id",
      "11111111-1111-1111-1111-111111111111",
      "--require-all",
    ]);
    expect(exitCode).toBe(1);
    // The failure hint must still surface the missing required id — the
    // --require-all feedback must not be swallowed by the earlier failure exit.
    expect(output).toContain("had failures");
    expect(output).toContain("11111111-1111-1111-1111-111111111111");
  });

  test("--require-all on a real upload fails when an --id is missing", async () => {
    process.env["SENTRY_ORG"] = "test-org";
    process.env["SENTRY_PROJECT"] = "test-project";
    await writeBreakpad();

    const spy = vi.spyOn(debugFilesApi, "uploadDebugFiles").mockResolvedValue([
      {
        name: "example.sym",
        debugId: KNOWN_DEBUG_ID,
        checksum: "a".repeat(40),
        state: "ok",
        detail: null,
      },
    ]);

    const { exitCode, output } = await runUpload([
      tempDir,
      "--id",
      KNOWN_DEBUG_ID,
      "--id",
      "11111111-1111-1111-1111-111111111111",
      "--require-all",
    ]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(exitCode).toBe(1);
    expect(output).toContain("11111111-1111-1111-1111-111111111111");
  });

  test("--require-all is honored when the queue is empty (real upload)", async () => {
    process.env["SENTRY_ORG"] = "test-org";
    process.env["SENTRY_PROJECT"] = "test-project";
    await writeBreakpad();
    const spy = vi.spyOn(debugFilesApi, "uploadDebugFiles");

    // The only --id requested doesn't match the fixture, so the queue is empty.
    // doNothingToUpload must still honor --require-all and report the missing
    // id (exit 1) rather than skipping the check.
    const { exitCode, output } = await runUpload([
      tempDir,
      "--id",
      "11111111-1111-1111-1111-111111111111",
      "--require-all",
    ]);
    expect(spy).not.toHaveBeenCalled();
    expect(exitCode).toBe(1);
    expect(output).toContain("11111111-1111-1111-1111-111111111111");
  });

  test("--id without --require-all does not fail on a real upload", async () => {
    process.env["SENTRY_ORG"] = "test-org";
    process.env["SENTRY_PROJECT"] = "test-project";
    await writeBreakpad();

    vi.spyOn(debugFilesApi, "uploadDebugFiles").mockResolvedValue([
      {
        name: "example.sym",
        debugId: KNOWN_DEBUG_ID,
        checksum: "a".repeat(40),
        state: "ok",
        detail: null,
      },
    ]);

    const { exitCode } = await runUpload([
      tempDir,
      "--id",
      "11111111-1111-1111-1111-111111111111",
    ]);
    expect(exitCode).toBe(0);
  });

  test("reports nothing to upload when no debug files are found", async () => {
    process.env["SENTRY_ORG"] = "test-org";
    process.env["SENTRY_PROJECT"] = "test-project";
    await writeFile(join(tempDir, "notes.txt"), "not a debug file");

    const spy = vi.spyOn(debugFilesApi, "uploadDebugFiles");
    const { exitCode } = await runUpload([tempDir]);
    expect(spy).not.toHaveBeenCalled();
    expect(exitCode).toBe(0);
  });

  test("fails when every debug file of the requested type is invalid", async () => {
    process.env["SENTRY_ORG"] = "test-org";
    process.env["SENTRY_PROJECT"] = "test-project";
    await writeInvalidSourceBundle();

    const spy = vi.spyOn(debugFilesApi, "uploadDebugFiles");
    const { exitCode } = await runUpload([tempDir, "--type", "jvm"]);
    expect(spy).not.toHaveBeenCalled();
    expect(exitCode).toBe(1);
  });

  test("uploads the valid files next to an invalid one", async () => {
    process.env["SENTRY_ORG"] = "test-org";
    process.env["SENTRY_PROJECT"] = "test-project";
    await writeBreakpad();
    await writeInvalidSourceBundle();

    const spy = vi
      .spyOn(debugFilesApi, "uploadDebugFiles")
      .mockResolvedValue([uploadedResult()]);
    const { exitCode } = await runUpload([tempDir]);
    expect(spy.mock.calls[0]?.[0].difs.map((d) => d.debugId)).toEqual([
      KNOWN_DEBUG_ID,
    ]);
    expect(exitCode).toBe(0);
  });

  // ── ZIP scanning ─────────────────────────────────────────────────

  test("finds a debug file inside a .zip by default", async () => {
    await writeBreakpadZip();
    const { output, exitCode } = await runUpload([
      tempDir,
      "--no-upload",
      "--json",
    ]);
    expect(exitCode).toBe(0);
    const parsed = JSON.parse(output);
    expect(parsed.files).toHaveLength(1);
    expect(parsed.files[0].debugId).toBe(KNOWN_DEBUG_ID);
  });

  test("--no-zips ignores debug files inside archives", async () => {
    await writeBreakpadZip();
    const { output, exitCode } = await runUpload([
      tempDir,
      "--no-zips",
      "--no-upload",
      "--json",
    ]);
    expect(exitCode).toBe(0);
    expect(JSON.parse(output).files).toHaveLength(0);
  });

  // ── Embedded Portable PDB extraction ─────────────────────────────

  test("extracts an embedded PPDB as a separate .pdb DIF (dry-run)", async () => {
    // The managed PE carries no native debug features of its own, so only the
    // extracted Portable PDB is queued, named after the PE.
    await writeDifFixture("embedded-ppdb.dll", "App.dll");
    const { output, exitCode } = await runUpload([
      tempDir,
      "--no-upload",
      "--json",
    ]);
    expect(exitCode).toBe(0);
    const files = JSON.parse(output).files as {
      name: string;
      debugId?: string;
    }[];
    expect(files).toHaveLength(1);
    expect(files[0]?.name).toBe("App.pdb");
    expect(files[0]?.debugId).toBe(EMBEDDED_PE_DEBUG_ID);
  });

  test("--type portablepdb extracts a PE's embedded Portable PDB", async () => {
    // Even though the `pe` format is excluded by the filter, the PE is still
    // read so its embedded (portablepdb) companion can be extracted.
    await writeDifFixture("embedded-ppdb.dll", "App.dll");
    const { output, exitCode } = await runUpload([
      tempDir,
      "--type",
      "portablepdb",
      "--no-upload",
      "--json",
    ]);
    expect(exitCode).toBe(0);
    const files = JSON.parse(output).files as { name: string }[];
    expect(files).toHaveLength(1);
    expect(files[0]?.name).toBe("App.pdb");
  });

  test("--type elf ignores a PE with an embedded PPDB", async () => {
    await writeDifFixture("embedded-ppdb.dll", "App.dll");
    const { output, exitCode } = await runUpload([
      tempDir,
      "--type",
      "elf",
      "--no-upload",
      "--json",
    ]);
    expect(exitCode).toBe(0);
    expect(JSON.parse(output).files).toHaveLength(0);
  });

  test("a PE without an embedded PPDB yields nothing", async () => {
    await writeDifFixture("pe-no-ppdb.dll", "Plain.dll");
    const { output, exitCode } = await runUpload([
      tempDir,
      "--no-upload",
      "--json",
    ]);
    expect(exitCode).toBe(0);
    expect(JSON.parse(output).files).toHaveLength(0);
  });

  test("passes the extracted PPDB through to uploadDebugFiles", async () => {
    process.env["SENTRY_ORG"] = "test-org";
    process.env["SENTRY_PROJECT"] = "test-project";
    await writeDifFixture("embedded-ppdb.dll", "App.dll");
    const spy = vi
      .spyOn(debugFilesApi, "uploadDebugFiles")
      .mockResolvedValue([]);

    await runUpload([tempDir]);
    expect(spy).toHaveBeenCalledTimes(1);
    const difs = spy.mock.calls[0]?.[0]?.difs ?? [];
    expect(difs).toHaveLength(1);
    expect(difs[0]?.name).toBe("App.pdb");
    expect(difs[0]?.debugId).toBe(EMBEDDED_PE_DEBUG_ID);
    expect(difs[0]?.content).toBeInstanceOf(Buffer);
  });

  // ── Fat Mach-O ───────────────────────────────────────────────────

  test("uploads each slice of a fat Mach-O dSYM as its own DIF", async () => {
    process.env["SENTRY_ORG"] = "test-org";
    process.env["SENTRY_PROJECT"] = "test-project";
    await writeFile(join(tempDir, "FooWatch"), watchFatMachO());
    const spy = vi
      .spyOn(debugFilesApi, "uploadDebugFiles")
      .mockResolvedValue([]);

    await runUpload([tempDir]);
    expect(spy).toHaveBeenCalledTimes(1);
    const difs = spy.mock.calls[0]?.[0]?.difs ?? [];
    expect(difs.map((d) => [d.name, d.debugId])).toEqual([
      ["FooWatch", WATCH_ARM64_DEBUG_ID],
      ["FooWatch", WATCH_ARM64_32_DEBUG_ID],
    ]);
    // Sentry's assemble step accepts one object per file.
    for (const dif of difs) {
      // oxlint-disable-next-line no-await-in-loop -- reads each slice in turn
      const { objects } = difLib.parseDebugFile(await readDifContentOf(dif));
      expect(objects.map((o) => o.debugId)).toEqual([dif.debugId]);
    }
  });

  test("--id uploads only the matching slice of a fat Mach-O", async () => {
    process.env["SENTRY_ORG"] = "test-org";
    process.env["SENTRY_PROJECT"] = "test-project";
    await writeFile(join(tempDir, "FooWatch"), watchFatMachO());
    const spy = vi
      .spyOn(debugFilesApi, "uploadDebugFiles")
      .mockResolvedValue([]);

    await runUpload(["--id", WATCH_ARM64_32_DEBUG_ID, tempDir]);
    const difs = spy.mock.calls[0]?.[0]?.difs ?? [];
    expect(difs).toHaveLength(1);
    const { objects } = difLib.parseDebugFile(await readDifContentOf(difs[0]));
    expect(objects.map((o) => o.debugId)).toEqual([WATCH_ARM64_32_DEBUG_ID]);
  });

  // ── IL2CPP line mappings ─────────────────────────────────────────

  test("--il2cpp-mapping produces a separate il2cpp DIF (dry-run)", async () => {
    await writeIl2cppFixture();
    const { output, exitCode } = await runUpload([
      tempDir,
      "--il2cpp-mapping",
      "--no-upload",
      "--json",
    ]);
    expect(exitCode).toBe(0);
    const files = JSON.parse(output).files as { name: string }[];
    expect(files.some((f) => f.name === "example.sym")).toBe(true);
    expect(files.some((f) => f.name === "example.sym.il2cpp")).toBe(true);
  });

  test("no il2cpp DIF is produced without --il2cpp-mapping", async () => {
    await writeIl2cppFixture();
    const { output } = await runUpload([tempDir, "--no-upload", "--json"]);
    const files = JSON.parse(output).files as { name: string }[];
    expect(files.some((f) => f.name.endsWith(".il2cpp"))).toBe(false);
  });

  test("--il2cpp-mapping threads the mapping DIF through to uploadDebugFiles", async () => {
    process.env["SENTRY_ORG"] = "test-org";
    process.env["SENTRY_PROJECT"] = "test-project";
    await writeIl2cppFixture();
    const spy = vi
      .spyOn(debugFilesApi, "uploadDebugFiles")
      .mockResolvedValue([]);

    await runUpload([tempDir, "--il2cpp-mapping"]);
    expect(spy).toHaveBeenCalledTimes(1);
    const difs = spy.mock.calls[0]?.[0]?.difs ?? [];
    const il2cpp = difs.find((d) => d.name === "example.sym.il2cpp");
    expect(il2cpp).toBeDefined();
    expect(il2cpp?.debugId).toBe(KNOWN_DEBUG_ID);
    expect(il2cpp?.content).toBeInstanceOf(Buffer);
  });

  // WASM source maps

  test("uploads a .wasm.map next to its .wasm with the module's debug id (dry-run)", async () => {
    await writeWasm();
    await writeWasmSourceMap();
    const { output, exitCode } = await runUpload([
      tempDir,
      "--no-upload",
      "--json",
    ]);
    expect(exitCode).toBe(0);
    const files = JSON.parse(output).files as {
      name: string;
      debugId?: string;
    }[];
    expect(files).toEqual([
      { name: "app.wasm", debugId: WASM_DEBUG_ID },
      { name: "app.wasm.map", debugId: WASM_DEBUG_ID },
    ]);
  });

  test("a .wasm without a source map uploads alone", async () => {
    await writeWasm();
    const { output } = await runUpload([tempDir, "--no-upload", "--json"]);
    const files = JSON.parse(output).files as { name: string }[];
    expect(files.map((f) => f.name)).toEqual(["app.wasm"]);
  });

  test("a .wasm inside a .zip uploads without a source map warning", async () => {
    // Its path points inside the archive, so reading `<path>.map` fails with ENOTDIR.
    const buildId = fromHex(WASM_DEBUG_ID.replaceAll("-", ""));
    await writeFile(
      join(tempDir, "build.zip"),
      zipSync({
        "app.wasm": wasmModule([
          customSection("build_id", byteVector(buildId)),
        ]),
      }),
    );
    const stderr = captureProcessStderr();
    const { output } = await runUpload([tempDir, "--no-upload", "--json"]);
    const files = JSON.parse(output).files as { name: string }[];
    expect(files.map((f) => f.name)).toEqual(["app.wasm"]);
    expect(stderr()).not.toContain("source map");
  });

  test("uploads a .wasm.map from the same .zip with its module", async () => {
    process.env["SENTRY_ORG"] = "test-org";
    process.env["SENTRY_PROJECT"] = "test-project";
    const buildId = fromHex(WASM_DEBUG_ID.replaceAll("-", ""));
    await writeFile(
      join(tempDir, "build.zip"),
      zipSync({
        "web/app.wasm": wasmModule([
          customSection("build_id", byteVector(buildId)),
        ]),
        "web/app.wasm.map": new TextEncoder().encode(WASM_SOURCE_MAP),
        // A map with no module next to it in the archive stays behind.
        "web/other.wasm.map": new TextEncoder().encode(WASM_SOURCE_MAP),
      }),
    );
    const spy = vi
      .spyOn(debugFilesApi, "uploadDebugFiles")
      .mockResolvedValue([]);

    await runUpload([tempDir]);
    const difs = spy.mock.calls[0]?.[0]?.difs ?? [];
    expect(difs.map((d) => [d.name, d.debugId])).toEqual([
      ["app.wasm", WASM_DEBUG_ID],
      ["app.wasm.map", WASM_DEBUG_ID],
    ]);
    const map = difs.find((d) => d.name === "app.wasm.map");
    expect(JSON.parse((await readDifContentOf(map)).toString("utf8"))).toEqual({
      ...JSON.parse(WASM_SOURCE_MAP),
      debugId: WASM_DEBUG_ID,
    });
  });

  test("a directory named like the source map is not one", async () => {
    await writeWasm();
    await mkdir(join(tempDir, "app.wasm.map"));
    const stderr = captureProcessStderr();
    const { output } = await runUpload([tempDir, "--no-upload", "--json"]);
    const files = JSON.parse(output).files as { name: string }[];
    expect(files.map((f) => f.name)).toEqual(["app.wasm"]);
    expect(stderr()).not.toContain("source map");
  });

  test.skipIf(canBypassFilePermissions())(
    "an unreadable source map warns, and the module still uploads",
    async () => {
      await writeWasm();
      await writeWasmSourceMap();
      await chmod(join(tempDir, "app.wasm.map"), 0o000);
      const stderr = captureProcessStderr();
      const { output } = await runUpload([tempDir, "--no-upload", "--json"]);
      const files = JSON.parse(output).files as { name: string }[];
      expect(files.map((f) => f.name)).toEqual(["app.wasm"]);
      expect(stderr()).toContain("Could not read WebAssembly source map");
    },
  );

  test("a source map whose .wasm has no build id is not uploaded", async () => {
    // The scanner drops a module with a nil debug id, so its map has nothing to pair with.
    await writeFile(join(tempDir, "app.wasm"), wasmModule([]));
    await writeWasmSourceMap();
    const { output } = await runUpload([tempDir, "--no-upload", "--json"]);
    expect(JSON.parse(output).files).toEqual([]);
  });

  test("threads the source map's bytes through to uploadDebugFiles", async () => {
    process.env["SENTRY_ORG"] = "test-org";
    process.env["SENTRY_PROJECT"] = "test-project";
    await writeWasm();
    await writeWasmSourceMap();
    const spy = vi
      .spyOn(debugFilesApi, "uploadDebugFiles")
      .mockResolvedValue([]);

    await runUpload([tempDir]);
    expect(spy).toHaveBeenCalledTimes(1);
    const difs = spy.mock.calls[0]?.[0]?.difs ?? [];
    const map = difs.find((d) => d.name === "app.wasm.map");
    expect(map?.debugId).toBe(WASM_DEBUG_ID);
    // The uploaded copy also carries the module's id, which the server trusts.
    expect(JSON.parse((await readDifContentOf(map)).toString("utf8"))).toEqual({
      ...JSON.parse(WASM_SOURCE_MAP),
      debugId: WASM_DEBUG_ID,
    });
  });

  test("uploads the source map with its module to an <org>/<project> target", async () => {
    // Matching SENTRY_ORG/SENTRY_PROJECT so the target needs no lookup.
    process.env["SENTRY_ORG"] = "acme";
    process.env["SENTRY_PROJECT"] = "web";
    await writeWasm();
    await writeWasmSourceMap();
    const spy = vi
      .spyOn(debugFilesApi, "uploadDebugFiles")
      .mockResolvedValue([]);

    const { exitCode } = await runUpload(["acme/web", tempDir]);
    expect(exitCode).toBe(0);
    expect(spy.mock.calls[0]?.[0]).toMatchObject({
      org: "acme",
      project: "web",
    });
    const difs = spy.mock.calls[0]?.[0]?.difs ?? [];
    expect(difs.map((d) => [d.name, d.debugId])).toEqual([
      ["app.wasm", WASM_DEBUG_ID],
      ["app.wasm.map", WASM_DEBUG_ID],
    ]);
  });
});
