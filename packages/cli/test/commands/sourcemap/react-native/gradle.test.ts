/**
 * Tests for `sentry react-native gradle`.
 *
 * Drives the command via `loader()`. Org/project resolution and the sourcemap
 * upload are spied; debug-ID injection runs for real against temp fixtures.
 */

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  type MockInstance,
  test,
  vi,
} from "vitest";
import { gradleCommand } from "../../../../src/commands/sourcemap/react-native/gradle.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as sourcemaps from "../../../../src/lib/api/sourcemaps.js";
import { ValidationError } from "../../../../src/lib/errors.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as resolveTarget from "../../../../src/lib/resolve-target.js";
import { loadCommand, at } from "../../../helpers.js";

let tmpDir: string;
let bundle: string;
let sourcemap: string;

function createContext(env: NodeJS.ProcessEnv = {}) {
  const writes: string[] = [];
  const errors: string[] = [];
  return {
    context: {
      stdout: {
        write: (data: string | Uint8Array) => {
          writes.push(
            typeof data === "string" ? data : new TextDecoder().decode(data),
          );
          return true;
        },
      },
      stderr: {
        write: (data: string | Uint8Array) => {
          errors.push(
            typeof data === "string" ? data : new TextDecoder().decode(data),
          );
          return true;
        },
      },
      cwd: tmpDir,
      env,
      process: { ...process, exitCode: undefined } as typeof process,
    },
    output: () => writes.join(""),
    /** What the command wrote to its stderr, such as the hint. */
    errors: () => errors.join(""),
  };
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

/** The Hermes magic bytes, then the bytecode version. */
const HERMES_BYTECODE = Buffer.from("c61fbc03c103191f60000000", "hex");

describe("react-native gradle", () => {
  let uploadSpy: MockInstance<(typeof sourcemaps)["uploadSourcemaps"]>;

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), "rn-gradle-"));
    bundle = join(tmpDir, "index.android.bundle");
    sourcemap = join(tmpDir, "index.android.bundle.map");
    await writeFile(bundle, 'console.log("hello");\n');
    await writeFile(
      sourcemap,
      JSON.stringify({
        version: 3,
        sources: ["index.js"],
        names: [],
        mappings: "",
        sourcesContent: ["console.log('hello');"],
      }),
    );
    vi.spyOn(resolveTarget, "resolveOrgAndProject").mockResolvedValue({
      orgDisplay: "acme",
      projectDisplay: "mobile",
      org: "acme",
      project: "mobile",
    });
    uploadSpy = vi
      .spyOn(sourcemaps, "uploadSourcemaps")
      .mockResolvedValue(undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(tmpDir, { recursive: true, force: true });
  });

  test("injects a debug id and uploads once (debug-id only)", async () => {
    const func = await loadCommand(gradleCommand);
    await func.call(createContext().context, { bundle, sourcemap });

    expect(uploadSpy).toHaveBeenCalledTimes(1);
    const opts = at(uploadSpy.mock.calls, 0)[0];
    expect(opts.org).toBe("acme");
    expect(opts.project).toBe("mobile");
    expect(opts.release).toBeUndefined();
    expect(opts.files.map((f) => f.url)).toEqual([
      "~/index.android.bundle",
      "~/index.android.bundle.map",
    ]);
    expect(opts.files[0]).toMatchObject({
      type: "minified_source",
      sourcemapFilename: "index.android.bundle.map",
    });
    expect(at(opts.files, 0).debugId).toMatch(/[0-9a-f-]{36}/);
    // The bundle on disk now carries the injected debug id.
    expect(await readFile(bundle, "utf8")).toContain("debugId");
  });

  test("uploads sources under the project root as relative paths", async () => {
    const original = {
      version: 3,
      sources: [
        `${tmpDir}/App.tsx`,
        `${tmpDir}/node_modules/react-native/index.js`,
        "/elsewhere/lib.js",
      ],
      names: [],
      mappings: "",
    };
    await writeFile(sourcemap, JSON.stringify(original));
    const { context } = createContext();
    const func = await loadCommand(gradleCommand);
    await func.call(context, { sourcemap, bundle });

    const files = at(uploadSpy.mock.calls, 0)[0].files;
    const map = files.find((f) => f.type === "source_map");
    expect(JSON.parse(map?.content?.toString("utf-8") ?? "{}").sources).toEqual(
      ["App.tsx", "node_modules/react-native/index.js", "/elsewhere/lib.js"],
    );
    // Only the uploaded copy is rewritten.
    expect(JSON.parse(await readFile(sourcemap, "utf-8")).sources).toEqual(
      original.sources,
    );
  });

  test("uploads once per distribution when a release is given", async () => {
    const func = await loadCommand(gradleCommand);
    await func.call(createContext().context, {
      bundle,
      sourcemap,
      release: "1.0.0",
      dist: ["1000", "1001"],
    });

    expect(uploadSpy).toHaveBeenCalledTimes(2);
    const dists = uploadSpy.mock.calls.map((c) => c[0].dist);
    expect(dists).toEqual(["1000", "1001"]);
    for (const call of uploadSpy.mock.calls) {
      expect(call[0].release).toBe("1.0.0");
    }
  });

  test("--dist without --release uses the proposed release", async () => {
    const func = await loadCommand(gradleCommand);
    await func.call(createContext({ SENTRY_RELEASE: "app@2.0.0" }).context, {
      bundle,
      sourcemap,
      dist: ["1000"],
    });

    expect(uploadSpy).toHaveBeenCalledTimes(1);
    expect(at(uploadSpy.mock.calls, 0)[0]).toMatchObject({
      release: "app@2.0.0",
      dist: "1000",
    });
  });

  test("threads --wait[=seconds] into the upload", async () => {
    const func = await loadCommand(gradleCommand);

    await func.call(createContext().context, { bundle, sourcemap });
    expect(at(uploadSpy.mock.calls, 0)[0]).toMatchObject({
      wait: false,
      maxWaitMs: 300_000,
    });

    // Bare `--wait` parses to the default 300 seconds.
    await func.call(createContext().context, { bundle, sourcemap, wait: 300 });
    expect(at(uploadSpy.mock.calls, 1)[0]).toMatchObject({
      wait: true,
      maxWaitMs: 300_000,
    });

    await func.call(createContext().context, { bundle, sourcemap, wait: 30 });
    expect(at(uploadSpy.mock.calls, 2)[0]).toMatchObject({
      wait: true,
      maxWaitMs: 30_000,
    });

    await func.call(createContext().context, { bundle, sourcemap, wait: 0 });
    expect(at(uploadSpy.mock.calls, 3)[0]).toMatchObject({
      wait: true,
      maxWaitMs: Number.POSITIVE_INFINITY,
    });
  });

  describe("Hermes bytecode bundle", () => {
    const hermesMap = JSON.stringify({
      version: 3,
      sources: ["index.js"],
      names: [],
      mappings: "AAAA",
    });

    beforeEach(async () => {
      await writeFile(bundle, HERMES_BYTECODE);
      await writeFile(sourcemap, hermesMap);
    });

    // getsentry/toolkit#3212: the snippet made the bytecode invalid, and the
    // Android Release app crashed on launch.
    test("without a debug ID: uploads both files unchanged, without one, and warns", async () => {
      const stderr = captureProcessStderr();
      const { context, output, errors } = createContext();
      const func = await loadCommand(gradleCommand);
      await func.call(context, {
        bundle,
        sourcemap,
        release: "1.0.0",
        dist: ["1000"],
      });

      expect(uploadSpy).toHaveBeenCalledTimes(1);
      const opts = at(uploadSpy.mock.calls, 0)[0];
      expect(opts).toMatchObject({ release: "1.0.0", dist: "1000" });
      expect(opts.files.map((f) => [f.type, f.url, f.debugId])).toEqual([
        ["minified_source", "~/index.android.bundle", undefined],
        ["source_map", "~/index.android.bundle.map", undefined],
      ]);
      expect(await readFile(bundle)).toEqual(HERMES_BYTECODE);
      expect(await readFile(sourcemap, "utf-8")).toBe(hermesMap);
      expect(stderr()).toContain(
        `No debug ID found in Hermes bundle ${bundle} or its sourcemap; ` +
          "uploading without one. Ensure the Sentry React Native Metro " +
          "plugin is configured.",
      );
      expect(output()).not.toContain("Debug ID");
      expect(errors()).toContain(
        "Uploaded 1 artifact set(s) without a debug ID.",
      );
    });

    test("without a debug ID or a release: still uploads, and warns nothing can match", async () => {
      const stderr = captureProcessStderr();
      const func = await loadCommand(gradleCommand);
      await func.call(createContext().context, { bundle, sourcemap });

      expect(uploadSpy).toHaveBeenCalledTimes(1);
      const opts = at(uploadSpy.mock.calls, 0)[0];
      expect(opts.release).toBeUndefined();
      expect(opts.files.map((f) => f.debugId)).toEqual([undefined, undefined]);
      expect(await readFile(bundle)).toEqual(HERMES_BYTECODE);
      expect(await readFile(sourcemap, "utf-8")).toBe(hermesMap);
      expect(stderr()).toContain(
        `No debug ID found in Hermes bundle ${bundle} or its sourcemap and ` +
          "no release given; Sentry can't match this upload to any event. " +
          "Configure the Sentry React Native Metro plugin, or pass --release.",
      );
    });

    test("without a debug ID: JSON output has no debugId", async () => {
      captureProcessStderr();
      const { context, output } = createContext();
      const func = await loadCommand(gradleCommand);
      await func.call(context, { bundle, sourcemap, json: true });

      const json = JSON.parse(output());
      expect(json).toEqual({ bundle, sourcemap, uploads: 1 });
    });

    test("with a debug ID in the sourcemap: uploads with it, files untouched", async () => {
      const id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
      const map = JSON.stringify({ ...JSON.parse(hermesMap), debugId: id });
      await writeFile(sourcemap, map);
      const stderr = captureProcessStderr();
      const { context, errors } = createContext();
      const func = await loadCommand(gradleCommand);
      await func.call(context, { bundle, sourcemap });

      const opts = at(uploadSpy.mock.calls, 0)[0];
      expect(opts.files.map((f) => f.debugId)).toEqual([id, id]);
      expect(await readFile(bundle)).toEqual(HERMES_BYTECODE);
      expect(await readFile(sourcemap, "utf-8")).toBe(map);
      expect(stderr()).not.toContain("No debug ID found");
      expect(errors()).toContain(`with debug ID ${id}`);
    });
  });

  test("rejects a missing bundle", async () => {
    const func = await loadCommand(gradleCommand);
    await expect(
      func.call(createContext().context, {
        bundle: join(tmpDir, "nope.bundle"),
        sourcemap,
      }),
    ).rejects.toThrow(ValidationError);
  });

  test("rejects an indexed RAM bundle", async () => {
    await writeFile(bundle, Buffer.from([0xe5, 0xd1, 0x0b, 0xfb, 0x00, 0x00]));
    const func = await loadCommand(gradleCommand);
    await expect(
      func.call(createContext().context, { bundle, sourcemap }),
    ).rejects.toThrow(/RAM bundle/);
  });
});
