/**
 * Tests for `debug-files wasm-upload` human output and the `--require-dwarf` gate.
 *
 * Output assertions cover the rendered string only; split and stamp behaviour is
 * covered by test/lib/wasm/prepare.test.ts.
 *
 * Vitest runs without a TTY, so `isPlainOutput()` is true and color tags are
 * stripped. That makes the expected strings stable and also proves plain mode
 * emits no stray tag markup.
 */

import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import chalk from "chalk";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  lacksDwarf,
  wasmUploadCommand,
} from "../../../src/commands/debug-files/wasm-upload.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as chunkUpload from "../../../src/lib/api/chunk-upload.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as debugFilesApi from "../../../src/lib/api/debug-files.js";
import { ContextError, ValidationError } from "../../../src/lib/errors.js";
import { COLORS } from "../../../src/lib/formatters/colors.js";
import { formatPrepareResult } from "../../../src/lib/formatters/wasm-prepare.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as resolveTarget from "../../../src/lib/resolve-target.js";
import {
  IGNORE_FILE_FLAG,
  NO_WAIT_FLAG,
  WAIT_FLAG,
} from "../../../src/lib/upload-flags.js";
import type { PrepareResult } from "../../../src/lib/wasm/prepare.js";
import {
  byteVector,
  CODE_SECTION_ID,
  customSection,
  fromHex,
  section,
  wasmModule,
} from "../../lib/wasm/helpers.js";

/** A split module with every optional field populated. */
const splitModule: PrepareResult = {
  path: "web/assets/maze.wasm",
  action: "split",
  quality: "dwarf",
  buildId: "d5bcf04a000040008000000000000000",
  companion: "web/assets/maze.debug.wasm",
};

/** A skipped module carrying a warning. */
const skippedModule: PrepareResult = {
  path: "web/assets/maze.nosym.wasm",
  action: "skipped",
  quality: "none",
  buildId: "00000000000040008000000000000000",
  warning: "already stripped (build_id present, no debug sections)",
};

/** Render a report that uploaded nothing, for the given modules. */
function report(...modules: PrepareResult[]): string {
  return formatPrepareResult({
    uploaded: false,
    modules,
    filesUploaded: 0,
  });
}

describe("formatPrepareResult", () => {
  test("gives each module its own table, keyed by full path", () => {
    const output = report({
      ...splitModule,
      path: "/build/out/nested/app.wasm",
      companion: "/symbols/app.debug.wasm",
    });

    expect(output).toContain("/build/out/nested/app.wasm");
    expect(output).toContain("Action");
    expect(output).toContain("Split");
    expect(output).toContain("Debug quality");
    expect(output).toContain("dwarf");
    expect(output).toContain("d5bcf04a000040008000000000000000");
    expect(output).toContain("/symbols/app.debug.wasm");
  });

  test("attaches a warning and a recommendation to their own module", () => {
    const output = report({
      path: "app.wasm",
      action: "skipped",
      quality: "symtab",
      warning: "no line-level symbolication (name/symtab only)",
      recommendation: "verify build flags emit DWARF",
    });

    expect(output).toContain("Skipped");
    expect(output).toContain("Warning");
    expect(output).toContain("no line-level symbolication (name/symtab only)");
    expect(output).toContain("Recommendation");
    expect(output).toContain("verify build flags emit DWARF");
  });

  test("labels each action", () => {
    const label = (action: PrepareResult["action"]) =>
      report({ ...splitModule, action });

    expect(label("split")).toContain("Split");
    expect(label("would-split")).toContain("Would split");
    expect(label("already-prepared")).toContain("Already prepared");
    expect(label("skipped")).toContain("Skipped");
  });

  test("prints quality as the JSON payload spells it", () => {
    const output = report({ ...splitModule, quality: "external-debug-info" });

    expect(output).toContain("external-debug-info");
  });

  test("omits Build ID and Companion when absent", () => {
    const output = report({
      path: "app.wasm",
      action: "skipped",
      quality: "symtab",
    });

    expect(output).not.toContain("Build ID");
    expect(output).not.toContain("Companion");
  });

  test("does not let markdown in a path alter the output", () => {
    // Underscores are emphasis markers in markdown; a real filename keeps them.
    const output = report({ ...splitModule, path: "build/_my_module_.wasm" });

    expect(output).toContain("build/_my_module_.wasm");
  });

  test("keeps a dry-run companion placeholder intact", () => {
    // A dry run cannot know the random build id, so it reports the name as a
    // template. The angle brackets must survive rendering.
    const output = report({
      ...splitModule,
      action: "would-split",
      companion: "symbols/app.<build-id>.debug.wasm",
    });

    expect(output).toContain("symbols/app.<build-id>.debug.wasm");
  });

  test("opens with the scanned count and pluralizes it", () => {
    expect(report(splitModule).split("\n")[0]).toBe("Found 1 wasm file");
    expect(report(splitModule, skippedModule).split("\n")[0]).toBe(
      "Found 2 wasm files",
    );
  });

  test("reports the upload target only after an upload", () => {
    const uploaded = formatPrepareResult({
      org: "my-org",
      project: "my-project",
      uploaded: true,
      modules: [splitModule],
      filesUploaded: 1,
    });

    expect(uploaded).toContain("Uploaded 1 debug file to my-org/my-project");
    expect(report(splitModule)).not.toContain("Uploaded");
  });

  test("renders a summary alone when no modules were found", () => {
    expect(report()).toContain("Found 0 wasm files");
  });

  test("colors the skip label red in terminal output", () => {
    process.env["SENTRY_PLAIN_OUTPUT"] = "0";
    const level = chalk.level;
    chalk.level = 3;
    try {
      expect(report(skippedModule)).toContain(chalk.hex(COLORS.red)("Skipped"));
    } finally {
      chalk.level = level;
      delete process.env["SENTRY_PLAIN_OUTPUT"];
    }
  });

  test("leaves no color tag markup in plain mode", () => {
    const output = formatPrepareResult({
      org: "my-org",
      project: "my-project",
      uploaded: true,
      modules: [splitModule, skippedModule],
      filesUploaded: 1,
    });

    expect(output).not.toMatch(/<\/?(muted|yellow|red|cyan)>/);
  });
});

describe("lacksDwarf", () => {
  const skipped = (quality: PrepareResult["quality"]): PrepareResult => ({
    path: "app.wasm",
    action: "skipped",
    quality,
  });

  test("fails a dangling external_debug_info pointer", () => {
    // The companion could not be resolved — a resolved one would have been
    // reported as already-prepared — so nothing reachable was uploaded.
    expect(lacksDwarf(skipped("external-debug-info"))).toBe(true);
  });

  test("fails a module with no usable debug info", () => {
    expect(lacksDwarf(skipped("symtab"))).toBe(true);
    expect(lacksDwarf(skipped("none"))).toBe(true);
  });

  test("passes a companion named directly on the command line", () => {
    expect(lacksDwarf(skipped("dwarf"))).toBe(false);
  });

  test("passes every module that produced a debug file", () => {
    expect(lacksDwarf(splitModule)).toBe(false);
    expect(lacksDwarf({ ...splitModule, action: "already-prepared" })).toBe(
      false,
    );
    expect(lacksDwarf({ ...splitModule, action: "would-split" })).toBe(false);
  });
});

describe("--build-id", () => {
  const BUILD_ID = "a1b2c3d4-e5f6-4788-99aa-bbccddeeff00";

  /** Run the command with `--build-id` over the given paths. */
  async function runWithBuildId(...paths: string[]): Promise<void> {
    const func = (await wasmUploadCommand.loader()) as unknown as (
      this: unknown,
      flags: Record<string, unknown>,
      ...rest: string[]
    ) => Promise<unknown>;
    const context = {
      stdout: { write: vi.fn(() => true) },
      stderr: { write: vi.fn(() => true) },
      cwd: "/tmp",
      env: {} as NodeJS.ProcessEnv,
      process: { ...process, exitCode: undefined } as typeof process,
    };
    await func.call(
      context,
      { "build-id": BUILD_ID, "dry-run": true, "no-upload": true },
      ...paths,
    );
  }

  /** A directory holding one module, so only the path kind is under test. */
  async function moduleDir(): Promise<{ dir: string; module: string }> {
    const dir = await mkdtemp(join(tmpdir(), "prepare-build-id-"));
    const module = join(dir, "app.wasm");
    await writeFile(module, wasmModule([]));
    return { dir, module };
  }

  test("is refused for a directory, which may hold several modules", async () => {
    const { dir } = await moduleDir();

    await expect(runWithBuildId(dir)).rejects.toThrow(ValidationError);
  });

  test("is refused for several paths", async () => {
    const { module } = await moduleDir();
    const second = await moduleDir();

    await expect(runWithBuildId(module, second.module)).rejects.toThrow(
      /single .wasm file/,
    );
  });

  test("is accepted for one named module", async () => {
    const { module } = await moduleDir();

    await expect(runWithBuildId(module)).resolves.toBeUndefined();
  });
});

describe("upload target", () => {
  test("is resolved before any module is modified", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wasm-upload-target-"));
    const module = join(dir, "app.wasm");
    const original = wasmModule([
      section(CODE_SECTION_ID, fromHex("00")),
      customSection(".debug_info", fromHex("0102")),
    ]);
    await writeFile(module, original);
    const spy = vi
      .spyOn(resolveTarget, "resolveOrgAndProject")
      .mockResolvedValue(null);

    const func = (await wasmUploadCommand.loader()) as unknown as (
      this: unknown,
      flags: Record<string, unknown>,
      ...rest: string[]
    ) => Promise<unknown>;
    const context = {
      stdout: { write: vi.fn(() => true) },
      stderr: { write: vi.fn(() => true) },
      cwd: dir,
      env: {} as NodeJS.ProcessEnv,
      process: { ...process, exitCode: undefined } as typeof process,
    };

    try {
      await expect(func.call(context, {}, module)).rejects.toThrow(
        ContextError,
      );
    } finally {
      spy.mockRestore();
    }
    // Neither stripped in place nor split into a companion.
    expect(new Uint8Array(await readFile(module))).toEqual(original);
    expect(await readdir(dir)).toEqual(["app.wasm"]);
  });

  test("is not resolved when every scanned file is a companion", async () => {
    // A lone wasm-split companion is skipped, leaving nothing to upload.
    const dir = await mkdtemp(join(tmpdir(), "wasm-upload-companions-"));
    await writeFile(
      join(dir, "app.debug.wasm"),
      wasmModule([
        section(CODE_SECTION_ID, fromHex("00")),
        customSection(".debug_info", fromHex("0102")),
      ]),
    );
    const spy = vi
      .spyOn(resolveTarget, "resolveOrgAndProject")
      .mockResolvedValue(null);

    const func = (await wasmUploadCommand.loader()) as unknown as (
      this: unknown,
      flags: Record<string, unknown>,
      ...rest: string[]
    ) => Promise<unknown>;
    const context = {
      stdout: { write: vi.fn(() => true) },
      stderr: { write: vi.fn(() => true) },
      cwd: dir,
      env: {} as NodeJS.ProcessEnv,
      process: { ...process, exitCode: undefined } as typeof process,
    };

    try {
      await expect(func.call(context, {}, dir)).resolves.toBeUndefined();
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});

describe("--ignore", () => {
  /** A module carrying inline DWARF, which a real run splits. */
  const dwarfModule = () =>
    wasmModule([
      section(CODE_SECTION_ID, fromHex("00")),
      customSection(".debug_info", fromHex("0102")),
    ]);

  test("matches paths relative to the scanned directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "wasm-upload-ignore-"));
    await mkdir(join(root, "vendor"));
    const kept = join(root, "app.wasm");
    const ignored = join(root, "vendor", "lib.wasm");
    await writeFile(kept, dwarfModule());
    await writeFile(ignored, dwarfModule());
    const before = new Uint8Array(await readFile(ignored));

    const func = (await wasmUploadCommand.loader()) as unknown as (
      this: unknown,
      flags: Record<string, unknown>,
      ...rest: string[]
    ) => Promise<unknown>;
    const context = {
      stdout: { write: vi.fn(() => true) },
      stderr: { write: vi.fn(() => true) },
      // Not the scanned directory: patterns must not depend on the cwd.
      cwd: tmpdir(),
      env: {} as NodeJS.ProcessEnv,
      process: { ...process, exitCode: undefined } as typeof process,
    };
    await func.call(
      context,
      { ignore: ["vendor/**"], "no-upload": true },
      root,
    );

    expect(new Uint8Array(await readFile(ignored))).toEqual(before);
    expect(await readdir(join(root, "vendor"))).toEqual(["lib.wasm"]);
    const companions = (await readdir(root)).filter((name) =>
      name.endsWith(".debug.wasm"),
    );
    expect(companions).toHaveLength(1);
  });
});

describe("directory scans", () => {
  test("skip node_modules and VCS dirs, and don't follow symlinks", async () => {
    const dwarfModule = () =>
      wasmModule([
        section(CODE_SECTION_ID, fromHex("00")),
        customSection(".debug_info", fromHex("0102")),
      ]);
    const root = await mkdtemp(join(tmpdir(), "wasm-upload-scan-"));
    const elsewhere = await mkdtemp(join(tmpdir(), "wasm-upload-outside-"));
    const untouched = [
      join(root, "node_modules", "dep", "dep.wasm"),
      join(root, ".git", "objects.wasm"),
      join(elsewhere, "linked.wasm"),
    ];
    await Promise.all(
      untouched.map(async (path) => {
        await mkdir(join(path, ".."), { recursive: true });
        await writeFile(path, dwarfModule());
      }),
    );
    await symlink(join(elsewhere, "linked.wasm"), join(root, "linked.wasm"));
    await symlink(elsewhere, join(root, "linked-dir"));
    await writeFile(join(root, "app.wasm"), dwarfModule());

    const func = (await wasmUploadCommand.loader()) as unknown as (
      this: unknown,
      flags: Record<string, unknown>,
      ...rest: string[]
    ) => Promise<unknown>;
    const context = {
      stdout: { write: vi.fn(() => true) },
      stderr: { write: vi.fn(() => true) },
      cwd: root,
      env: {} as NodeJS.ProcessEnv,
      process: { ...process, exitCode: undefined } as typeof process,
    };
    await func.call(context, { "no-upload": true }, root);

    const after = await Promise.all(untouched.map((path) => readFile(path)));
    for (const content of after) {
      expect(new Uint8Array(content)).toEqual(dwarfModule());
    }
    expect(await readdir(elsewhere)).toEqual(["linked.wasm"]);
    const companions = (await readdir(root)).filter((name) =>
      name.endsWith(".debug.wasm"),
    );
    expect(companions).toHaveLength(1);
  });
});

describe("review follow-ups", () => {
  const dwarfModule = () =>
    wasmModule([
      section(CODE_SECTION_ID, fromHex("00")),
      customSection(".debug_info", fromHex("0102")),
    ]);

  /** Run the command over `paths` with `flags`, writing nothing to Sentry. */
  async function run(
    flags: Record<string, unknown>,
    ...paths: string[]
  ): Promise<void> {
    const func = (await wasmUploadCommand.loader()) as unknown as (
      this: unknown,
      flags: Record<string, unknown>,
      ...rest: string[]
    ) => Promise<unknown>;
    const context = {
      stdout: { write: vi.fn(() => true) },
      stderr: { write: vi.fn(() => true) },
      cwd: "/tmp",
      env: {} as NodeJS.ProcessEnv,
      process: { ...process, exitCode: undefined } as typeof process,
    };
    await func.call(context, { "no-upload": true, ...flags }, ...paths);
  }

  test("uses the shared --wait, --no-wait and --ignore-file flags", () => {
    const flags = wasmUploadCommand.parameters.flags ?? {};
    expect(flags["wait"]).toBe(WAIT_FLAG);
    expect(flags["no-wait"]).toBe(NO_WAIT_FLAG);
    expect(flags["ignore-file"]).toBe(IGNORE_FILE_FLAG);
    expect(flags).not.toHaveProperty("wait-for");
  });

  test("-n is --dry-run and -o is --out-dir", () => {
    expect(wasmUploadCommand.parameters.aliases).toMatchObject({
      n: "dry-run",
      o: "out-dir",
    });
  });

  test("accepts a named module whatever its extension", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wasm-upload-ext-"));
    const module = join(dir, "app.bin");
    await writeFile(module, dwarfModule());

    await run({}, module);

    expect(await readdir(dir)).toHaveLength(2);
  });

  test("rejects a named file that is not a module", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wasm-upload-ext-"));
    const notes = join(dir, "notes.wasm");
    await writeFile(notes, "not a module");

    await expect(run({}, notes)).rejects.toThrow(/WebAssembly module/);
  });

  test("reads every --ignore-file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wasm-upload-ignore-files-"));
    await Promise.all(
      ["a.wasm", "b.wasm", "c.wasm"].map((name) =>
        writeFile(join(dir, name), dwarfModule()),
      ),
    );
    const lists = await mkdtemp(join(tmpdir(), "wasm-upload-ignore-lists-"));
    await writeFile(join(lists, "one"), "a.wasm\n");
    await writeFile(join(lists, "two"), "b.wasm\n");

    await run({ "ignore-file": [join(lists, "one"), join(lists, "two")] }, dir);

    const companions = (await readdir(dir)).filter((name) =>
      name.endsWith(".debug.wasm"),
    );
    expect(companions).toEqual([expect.stringMatching(/^c\./)]);
  });

  test("never lets two modules write one companion", async () => {
    const root = await mkdtemp(join(tmpdir(), "wasm-upload-collide-"));
    const buildId = customSection(
      "build_id",
      byteVector(new Uint8Array(16).fill(0x42)),
    );
    const modules = ["01", "02"].map((byte) =>
      wasmModule([
        section(CODE_SECTION_ID, fromHex(byte)),
        buildId,
        customSection(".debug_info", fromHex("0102")),
      ]),
    );
    await Promise.all(
      ["a", "b"].map(async (sub, index) => {
        await mkdir(join(root, sub));
        await writeFile(
          join(root, sub, "app.wasm"),
          modules[index] as Uint8Array,
        );
      }),
    );
    const outDir = join(root, "symbols");

    await run({ "out-dir": outDir }, join(root, "a"), join(root, "b"));

    expect(await readdir(outDir)).toHaveLength(1);
    expect(new Uint8Array(await readFile(join(root, "b", "app.wasm")))).toEqual(
      modules[1],
    );
  });
});

describe("--wait", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // isCi ignores "false", so these pin CI detection regardless of the host.
  const outsideCi = { CI: "false", GITHUB_ACTIONS: "false" };
  const inCi = { CI: "true" };
  test.each([
    { flags: {}, env: outsideCi, wait: false, maxWaitMs: 300_000 },
    { flags: {}, env: inCi, wait: true, maxWaitMs: 300_000 },
    { flags: { "no-wait": true }, env: inCi, wait: false, maxWaitMs: 300_000 },
    { flags: { wait: 600 }, env: outsideCi, wait: true, maxWaitMs: 600_000 },
  ])(
    "$flags with $env waits: $wait, limit $maxWaitMs ms",
    async ({ flags, env, wait, maxWaitMs }) => {
      const dir = await mkdtemp(join(tmpdir(), "wasm-upload-wait-"));
      await writeFile(
        join(dir, "app.wasm"),
        wasmModule([
          section(CODE_SECTION_ID, fromHex("00")),
          customSection(".debug_info", fromHex("0102")),
        ]),
      );
      vi.spyOn(resolveTarget, "resolveOrgAndProject").mockResolvedValue({
        org: "test-org",
        project: "test-project",
      } as Awaited<ReturnType<typeof resolveTarget.resolveOrgAndProject>>);
      vi.spyOn(chunkUpload, "getChunkUploadOptions").mockResolvedValue({
        url: "https://us.sentry.io/api/0/chunk-upload/",
        chunkSize: 8192,
        chunksPerRequest: 64,
        maxRequestSize: 1_048_576,
        hashAlgorithm: "sha1",
        concurrency: 8,
        compression: ["gzip"],
      });
      const upload = vi
        .spyOn(debugFilesApi, "uploadDebugFiles")
        .mockResolvedValue([]);

      const func = (await wasmUploadCommand.loader()) as unknown as (
        this: unknown,
        flags: Record<string, unknown>,
        ...rest: string[]
      ) => Promise<unknown>;
      const context = {
        stdout: { write: vi.fn(() => true) },
        stderr: { write: vi.fn(() => true) },
        cwd: dir,
        env: env as NodeJS.ProcessEnv,
        process: { ...process, exitCode: undefined } as typeof process,
      };
      await func.call(context, flags, dir);

      expect(upload.mock.calls[0]?.[0]).toMatchObject({ wait, maxWaitMs });
    },
  );

  test("rejects --wait together with --no-wait", async () => {
    const func = (await wasmUploadCommand.loader()) as unknown as (
      this: unknown,
      flags: Record<string, unknown>,
      ...rest: string[]
    ) => Promise<unknown>;
    const context = {
      stdout: { write: vi.fn(() => true) },
      stderr: { write: vi.fn(() => true) },
      cwd: tmpdir(),
      env: {} as NodeJS.ProcessEnv,
      process: { ...process, exitCode: undefined } as typeof process,
    };
    await expect(
      func.call(context, { wait: 60, "no-wait": true }, tmpdir()),
    ).rejects.toThrow(ValidationError);
  });
});
