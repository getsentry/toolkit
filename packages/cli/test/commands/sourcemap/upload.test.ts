/**
 * Tests for the strict-by-default zero-pairs behavior on `sentry
 * sourcemap inject` / `upload`, including the per-shape diagnostic
 * branches in `buildEmptyDiscoveryError`.
 */

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { buildApplication, run } from "@stricli/core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { injectCommand } from "../../../src/commands/sourcemap/inject.js";
import {
  parseWaitSeconds,
  uploadCommand,
} from "../../../src/commands/sourcemap/upload.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as sourcemapsApi from "../../../src/lib/api/sourcemaps.js";
import { setAuthToken } from "../../../src/lib/db/auth.js";
import { setOrgRegion } from "../../../src/lib/db/regions.js";
import { buildRouteMap } from "../../../src/lib/route-map.js";
import { ApiError, ValidationError } from "../../../src/lib/errors.js";
import { getDebugIdSnippet } from "../../../src/lib/sourcemap/debug-id.js";
import { buildEmptyDiscoveryError } from "../../../src/lib/sourcemap/inject.js";
import type { Writer } from "../../../src/types/index.js";
import {
  encodeModule,
  makeBuildIdSection,
} from "../../../src/lib/wasm/binary.js";
import { uuidToBytes } from "../../../src/lib/wasm/build-id.js";
import { mockFetch, useTestConfigDir } from "../../helpers.js";

/** Deterministic wasm build id, and the debug ID it maps to. */
const WASM_DEBUG_ID = "00000000-0000-4000-8000-000000000000";

/** Write `<stem>.wasm` + `<stem>.wasm.map` into `dir`. */
async function writeWasmPair(
  dir: string,
  stem: string,
  buildId?: string,
): Promise<{ wasmPath: string; mapPath: string }> {
  const sections = buildId
    ? [makeBuildIdSection(uuidToBytes(buildId) as Uint8Array)]
    : [];
  const wasmPath = join(dir, `${stem}.wasm`);
  const mapPath = join(dir, `${stem}.wasm.map`);
  await writeFile(wasmPath, encodeModule(sections));
  await writeFile(
    mapPath,
    JSON.stringify({ version: 3, sources: ["a.c"], names: [], mappings: "" }),
  );
  return { wasmPath, mapPath };
}

type InjectFuncArgs = {
  ext?: string;
  ignore?: string;
  "dry-run"?: boolean;
  "allow-empty"?: boolean;
};
type UploadFuncArgs = {
  release?: string;
  dist?: string;
  "url-prefix"?: string;
  ext?: string;
  ignore?: string;
  "ignore-file"?: string;
  "strip-prefix"?: string[];
  "strip-common-prefix"?: boolean;
  "no-rewrite"?: boolean;
  "allow-empty"?: boolean;
  wait?: number | string;
  "no-wait"?: boolean;
};
type CmdFunc<A> = (this: unknown, flags: A, dir: string) => Promise<unknown>;

function makeContext(env: NodeJS.ProcessEnv = {}) {
  return {
    stdout: { write: vi.fn<Writer["write"]>(() => true) },
    stderr: { write: vi.fn<Writer["write"]>(() => true) },
    cwd: "/tmp",
    env,
  };
}

describe("buildEmptyDiscoveryError — bundler hint", () => {
  test.each([
    ["/app/dist", /vite.*webpack/i],
    ["/app/.next/static/chunks", /productionBrowserSourceMaps: false/],
    ["/app/.next/static/immutable/chunks", /productionBrowserSourceMaps/],
    ["C:\\app\\.next\\static\\chunks", /productionBrowserSourceMaps/],
    ["/app/.next/server", /serverSourceMaps/],
    ["/app/not.next/static", /vite.*webpack/i],
  ])("%s", (dir, hint) => {
    for (const diag of [
      { jsFiles: 3, mapFiles: 0 },
      { jsFiles: 3, mapFiles: 1 },
    ]) {
      const msg = buildEmptyDiscoveryError(dir, diag).message;
      expect(msg).toMatch(hint);
      expect(msg).toContain("--allow-empty");
    }
  });
});

describe("sourcemap inject command — --allow-empty behavior", () => {
  let dir: string;
  let func: CmdFunc<InjectFuncArgs>;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "sentry-inject-cmd-"));
    func = (await injectCommand.loader()) as unknown as CmdFunc<InjectFuncArgs>;
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("empty directory: throws actionable ValidationError", async () => {
    const ctx = makeContext();
    try {
      await func.call(ctx, {}, dir);
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ValidationError);
      const msg = (err as Error).message;
      expect(msg).toContain(dir);
      expect(msg).toContain("--allow-empty");
      expect(msg).toMatch(/no JS or sourcemap files/i);
    }
  });

  test("empty directory with --allow-empty: succeeds silently", async () => {
    const ctx = makeContext();
    await expect(
      func.call(ctx, { "allow-empty": true }, dir),
    ).resolves.toBeUndefined();
  });

  test("directory with a .js + .map pair: succeeds (0 pairs guard not triggered)", async () => {
    await writeFile(join(dir, "app.js"), "console.log(1)\n");
    await writeFile(join(dir, "app.js.map"), '{"version":3}\n');
    const ctx = makeContext();
    await expect(func.call(ctx, {}, dir)).resolves.toBeUndefined();
  });

  test(".js files without matching .map files: throws with bundler hint", async () => {
    await writeFile(join(dir, "app.js"), "console.log(1)\n");
    await writeFile(join(dir, "other.js"), "console.log(2)\n");
    const ctx = makeContext();
    try {
      await func.call(ctx, {}, dir);
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ValidationError);
      const msg = (err as Error).message;
      expect(msg).toContain("2 JS file(s)");
      expect(msg).toMatch(/vite|webpack/i);
      expect(msg).toContain("sourcemap");
    }
  });

  test(".map files without matching .js files: throws with mismatch hint", async () => {
    await writeFile(join(dir, "app.js.map"), '{"version":3}\n');
    const ctx = makeContext();
    try {
      await func.call(ctx, {}, dir);
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ValidationError);
      const msg = (err as Error).message;
      expect(msg).toContain(".map file(s)");
      expect(msg).toContain("no companion JS");
    }
  });

  test("js and map present but no basename match: reports both counts", async () => {
    await writeFile(join(dir, "app.abc123.js"), "console.log(1)\n");
    await writeFile(join(dir, "app.js.map"), '{"version":3}\n');
    const ctx = makeContext();
    try {
      await func.call(ctx, {}, dir);
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ValidationError);
      const msg = (err as Error).message;
      expect(msg).toContain("1 JS");
      expect(msg).toContain("1 .map");
      expect(msg).toContain("sourceMappingURL");
    }
  });

  test("non-existent directory: throws with distinct 'does not exist' message", async () => {
    const missing = join(dir, "does-not-exist");
    const ctx = makeContext();
    try {
      await func.call(ctx, {}, missing);
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ValidationError);
      const msg = (err as Error).message;
      expect(msg).toContain(missing);
      expect(msg).toMatch(/does not exist/i);
      expect(msg).not.toContain("--allow-empty");
    }
  });

  test("path is a file, not a directory: throws with distinct message", async () => {
    const filePath = join(dir, "not-a-dir.txt");
    await writeFile(filePath, "hello\n");
    const ctx = makeContext();
    try {
      await func.call(ctx, {}, filePath);
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ValidationError);
      const msg = (err as Error).message;
      expect(msg).toContain(filePath);
      expect(msg).toMatch(/not a directory/i);
    }
  });

  test("--dry-run + empty directory: still errors (dry-run is not an escape hatch)", async () => {
    const ctx = makeContext();
    await expect(
      func.call(ctx, { "dry-run": true }, dir),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  test("--dry-run + --allow-empty: succeeds silently", async () => {
    const ctx = makeContext();
    await expect(
      func.call(ctx, { "dry-run": true, "allow-empty": true }, dir),
    ).resolves.toBeUndefined();
  });

  test("sourceMappingURL: follows external map reference when convention fails", async () => {
    // JS file with sourceMappingURL pointing to a differently-named map
    await writeFile(
      join(dir, "bundle.js"),
      "console.log(1)\n//# sourceMappingURL=bundle.abc123.js.map\n",
    );
    // Map file with non-convention name (no bundle.js.map exists)
    await writeFile(
      join(dir, "bundle.abc123.js.map"),
      JSON.stringify({ version: 3, sources: [], names: [], mappings: "" }),
    );
    const ctx = makeContext();
    await expect(func.call(ctx, {}, dir)).resolves.toBeUndefined();
  });

  test("sourceMappingURL: prefers convention naming over directive", async () => {
    // JS file with sourceMappingURL pointing to a different file
    await writeFile(
      join(dir, "app.js"),
      "console.log(1)\n//# sourceMappingURL=other.js.map\n",
    );
    // Convention map exists — should be used
    await writeFile(
      join(dir, "app.js.map"),
      JSON.stringify({ version: 3, sources: [], names: [], mappings: "" }),
    );
    // The directive target also exists
    await writeFile(
      join(dir, "other.js.map"),
      JSON.stringify({ version: 3, sources: [], names: [], mappings: "" }),
    );
    const ctx = makeContext();
    // Should succeed (convention-based match found first)
    await expect(func.call(ctx, {}, dir)).resolves.toBeUndefined();
  });

  test("sourceMappingURL: valid inline data: URL is injected (1 pair)", async () => {
    // eyJ2ZXJzaW9uIjozfQ== === {"version":3}
    await writeFile(
      join(dir, "inline.js"),
      "console.log(1)\n//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozfQ==\n",
    );
    // No convention map — the inline map is discovered as a pair and injected.
    const ctx = makeContext();
    await expect(func.call(ctx, {}, dir)).resolves.toBeUndefined();
  });

  test("wasm pair: stamps the map with the module's build_id", async () => {
    const { mapPath } = await writeWasmPair(dir, "app", WASM_DEBUG_ID);
    const ctx = makeContext();

    await expect(func.call(ctx, {}, dir)).resolves.toBeUndefined();

    const map = JSON.parse(await readFile(mapPath, "utf-8"));
    expect(map.debug_id).toBe(WASM_DEBUG_ID);
    expect(map.debugId).toBe(WASM_DEBUG_ID);
  });

  test("wasm pair alongside a JS pair: both are injected", async () => {
    await writeFile(join(dir, "app.js"), "console.log(1)\n");
    await writeFile(join(dir, "app.js.map"), '{"version":3}\n');
    const { mapPath } = await writeWasmPair(dir, "mod", WASM_DEBUG_ID);
    const ctx = makeContext();

    await expect(func.call(ctx, {}, dir)).resolves.toBeUndefined();

    expect(await readFile(join(dir, "app.js"), "utf-8")).toContain(
      "//# debugId=",
    );
    expect(JSON.parse(await readFile(mapPath, "utf-8")).debug_id).toBe(
      WASM_DEBUG_ID,
    );
  });

  test("wasm-only directory does not trip the missing-.map guard", async () => {
    await writeWasmPair(dir, "app", WASM_DEBUG_ID);
    const ctx = makeContext();

    await expect(func.call(ctx, {}, dir)).resolves.toBeUndefined();
  });

  test(".wasm files without .wasm.map: error recommends -gsource-map", async () => {
    await writeFile(
      join(dir, "app.wasm"),
      encodeModule([
        makeBuildIdSection(uuidToBytes(WASM_DEBUG_ID) as Uint8Array),
      ]),
    );
    const ctx = makeContext();
    try {
      await func.call(ctx, {}, dir);
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ValidationError);
      const msg = (err as Error).message;
      expect(msg).toContain("1 .wasm file(s)");
      expect(msg).toContain("-gsource-map");
    }
  });

  test("--dry-run over a wasm pair: writes nothing", async () => {
    const { wasmPath, mapPath } = await writeWasmPair(dir, "app");
    const wasmBefore = await readFile(wasmPath);
    const mapBefore = await readFile(mapPath);
    const ctx = makeContext();

    await func.call(ctx, { "dry-run": true }, dir);

    expect(await readFile(wasmPath)).toEqual(wasmBefore);
    expect(await readFile(mapPath)).toEqual(mapBefore);
  });

  test("--dry-run over a wasm pair: reports the pair it would change", async () => {
    await writeWasmPair(dir, "stamped", WASM_DEBUG_ID);
    await writeWasmPair(dir, "unstamped");
    const ctx = makeContext();

    await func.call(ctx, { "dry-run": true }, dir);

    const out = ctx.stdout.write.mock.calls.map((c) => String(c[0])).join("");
    expect(out).toMatch(/Files modified\W+2/);
    expect(out).toMatch(new RegExp(`✓ \\S*stamped\\.wasm → ${WASM_DEBUG_ID}`));
    expect(out).toMatch(/✓ \S*unstamped\.wasm → \(pending\)/);
  });

  test("--ignore: ignored wasm files are not counted in the zero-pairs error", async () => {
    await writeWasmPair(dir, "app", WASM_DEBUG_ID);
    const ctx = makeContext();
    try {
      await func.call(ctx, { ignore: "*.wasm" }, dir);
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ValidationError);
      const msg = (err as Error).message;
      expect(msg).not.toContain("none pair up");
      expect(msg).toContain("1 .wasm.map file(s)");
    }
  });

  test("--ignore: ignored JS files are not counted in the zero-pairs error", async () => {
    await mkdir(join(dir, "vendor"));
    await writeFile(join(dir, "vendor", "lib.js"), "console.log(1)\n");
    await writeFile(join(dir, "vendor", "lib.js.map"), '{"version":3}\n');
    const ctx = makeContext();
    try {
      await func.call(ctx, { ignore: "vendor/**" }, dir);
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as Error).message).toMatch(/no JS or sourcemap files/i);
    }
  });

  test("sourceMappingURL: invalid inline base64 is skipped (zero pairs)", async () => {
    await writeFile(
      join(dir, "bad-inline.js"),
      "console.log(1)\n//# sourceMappingURL=data:application/json;base64,@@@not-base64@@@\n",
    );
    // Non-fatal skip → no pairs → actionable ValidationError, not a crash.
    const ctx = makeContext();
    await expect(func.call(ctx, {}, dir)).rejects.toBeInstanceOf(
      ValidationError,
    );
  });
});

describe("sourcemap upload command — --allow-empty behavior", () => {
  let dir: string;
  let func: CmdFunc<UploadFuncArgs>;
  let savedEnv: Record<string, string | undefined>;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "sentry-upload-cmd-"));
    // Short-circuit resolveOrgAndProject so tests don't need DSN/config.
    savedEnv = {
      SENTRY_ORG: process.env["SENTRY_ORG"],
      SENTRY_PROJECT: process.env["SENTRY_PROJECT"],
    };
    process.env["SENTRY_ORG"] = "test-org";
    process.env["SENTRY_PROJECT"] = "test-project";
    func = (await uploadCommand.loader()) as unknown as CmdFunc<UploadFuncArgs>;
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = v;
      }
    }
  });

  test("empty directory: throws actionable ValidationError", async () => {
    const ctx = makeContext();
    try {
      await func.call(ctx, {}, dir);
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ValidationError);
      const msg = (err as Error).message;
      expect(msg).toContain(dir);
      expect(msg).toContain("--allow-empty");
    }
  });

  test("empty directory with --allow-empty: succeeds silently", async () => {
    const ctx = makeContext();
    await expect(
      func.call(ctx, { "allow-empty": true }, dir),
    ).resolves.toBeUndefined();
  });

  test("empty directory with --allow-empty: does not require credentials", async () => {
    // The library-only / conditional-release-skip cases named in the
    // docs may run without DSN/org/project context. With nothing to
    // upload, the command must not insist on resolving them.
    delete process.env["SENTRY_ORG"];
    delete process.env["SENTRY_PROJECT"];
    const ctx = makeContext();
    await expect(
      func.call(ctx, { "allow-empty": true }, dir),
    ).resolves.toBeUndefined();
  });

  test("directory with .js files but no .map files: throws", async () => {
    await mkdir(join(dir, "_astro"));
    await writeFile(join(dir, "_astro", "app.js"), "console.log(1)\n");
    const ctx = makeContext();
    await expect(func.call(ctx, {}, dir)).rejects.toBeInstanceOf(
      ValidationError,
    );
  });

  test("non-existent directory: throws before resolving org/project", async () => {
    // Cleared so the dir-check has to fire first to produce a useful error.
    delete process.env["SENTRY_ORG"];
    delete process.env["SENTRY_PROJECT"];
    const missing = join(dir, "does-not-exist");
    const ctx = makeContext();
    try {
      await func.call(ctx, {}, missing);
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as Error).message).toBe(
        `Directory '${missing}' does not exist.`,
      );
    }
  });

  test("non-existent directory with --allow-empty: skips it and names it", async () => {
    // Bundler plugins upload each build output in turn with allowEmpty, so a
    // missing output must not abort the outputs after it.
    const missing = join(dir, "does-not-exist");
    const ctx = makeContext();
    await func.call(ctx, { "allow-empty": true }, missing);
    expect(ctx.stdout.write.mock.calls.join("")).toMatch(/Files uploaded\W+0/);
    // The hint goes to stderr because the test's stdout is not a TTY.
    expect(ctx.stderr.write.mock.calls.join("")).toContain(
      `Directory '${missing}' does not exist`,
    );
  });

  test("path that is a file with --allow-empty: still throws", async () => {
    const file = join(dir, "bundle.js");
    await writeFile(file, "console.log(1)\n");
    await expect(
      func.call(makeContext(), { "allow-empty": true }, file),
    ).rejects.toThrow(`Path '${file}' is not a directory.`);
  });

  test("stat failure other than ENOENT with --allow-empty: still throws", async () => {
    // A path under a file fails with ENOTDIR, which is not a missing directory.
    await writeFile(join(dir, "bundle.js"), "console.log(1)\n");
    const target = join(dir, "bundle.js", "dist");
    await expect(
      func.call(makeContext(), { "allow-empty": true }, target),
    ).rejects.toThrow(`Cannot read directory '${target}'`);
  });

  test("error path does not mutate files (js-only dir)", async () => {
    // Discovery must be read-only — injection only runs once we've
    // decided the upload will proceed.
    await mkdir(join(dir, "_astro"));
    const jsPath = join(dir, "_astro", "app.js");
    const original = "console.log(1)\n";
    await writeFile(jsPath, original);
    const ctx = makeContext();
    await expect(func.call(ctx, {}, dir)).rejects.toBeInstanceOf(
      ValidationError,
    );
    const after = await readFile(jsPath, "utf-8");
    expect(after).toBe(original);
    expect(after).not.toContain("_sentryDebugIds");
    expect(after).not.toContain("sentry-dbid");
  });

  test("happy path: directory with JS+map pair invokes uploadSourcemaps", async () => {
    await mkdir(join(dir, "_astro"));
    const jsPath = join(dir, "_astro", "app.js");
    const mapPath = join(dir, "_astro", "app.js.map");
    await writeFile(jsPath, "console.log(1)\n");
    await writeFile(
      mapPath,
      JSON.stringify({
        version: 3,
        sources: ["app.ts"],
        names: [],
        mappings: "",
      }),
    );

    const uploadSpy = vi
      .spyOn(sourcemapsApi, "uploadSourcemaps")
      .mockResolvedValue(undefined);
    try {
      const ctx = makeContext();
      await func.call(ctx, {}, dir);
      expect(uploadSpy).toHaveBeenCalledTimes(1);
      const callArgs = uploadSpy.mock.calls[0]?.[0];
      expect(callArgs?.org).toBe("test-org");
      expect(callArgs?.project).toBe("test-project");
      expect(callArgs?.files).toHaveLength(2);
      const types = callArgs?.files.map((f) => f.type);
      expect(types).toContain("minified_source");
      expect(types).toContain("source_map");
    } finally {
      uploadSpy.mockRestore();
    }
  });

  test.each<[string, NodeJS.ProcessEnv, UploadFuncArgs, boolean, number]>([
    ["outside CI", {}, {}, false, 300_000],
    ["in CI", { CI: "true" }, {}, true, 300_000],
    [
      "in CI with --no-wait",
      { GITHUB_ACTIONS: "true" },
      { "no-wait": true },
      false,
      300_000,
    ],
    ["outside CI with --wait", {}, { wait: 300 }, true, 300_000],
    ["outside CI with --wait=600", {}, { wait: 600 }, true, 600_000],
    ["with wait: 0", {}, { wait: 0 }, true, Number.POSITIVE_INFINITY],
    [
      'from the SDK with wait: "0"',
      {},
      { wait: "0" },
      true,
      Number.POSITIVE_INFINITY,
    ],
    ['from the SDK with wait: "600"', {}, { wait: "600" }, true, 600_000],
  ])(
    "waits for processing %s",
    async (_name, env, flags, expectedWait, expectedMaxWaitMs) => {
      await writeFile(join(dir, "app.js"), "console.log(1)\n");
      await writeFile(
        join(dir, "app.js.map"),
        JSON.stringify({ version: 3, sources: [], names: [], mappings: "" }),
      );
      const uploadSpy = vi
        .spyOn(sourcemapsApi, "uploadSourcemaps")
        .mockResolvedValue(undefined);
      try {
        await func.call(makeContext(env), flags, dir);
        expect(uploadSpy.mock.calls[0]?.[0]).toMatchObject({
          wait: expectedWait,
          maxWaitMs: expectedMaxWaitMs,
        });
      } finally {
        uploadSpy.mockRestore();
      }
    },
  );

  test("rejects --wait with --no-wait", async () => {
    await expect(
      func.call(makeContext(), { wait: 300, "no-wait": true }, dir),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  test.each<[string, number]>([
    ["", 300],
    ["600", 600],
    ["0", 0],
  ])("parseWaitSeconds(%o) is %d", (input, expected) => {
    expect(parseWaitSeconds(input)).toBe(expected);
  });

  test.each(["./dist", "-1", "1.5", "ten"])(
    "parseWaitSeconds rejects %o",
    (input) => {
      expect(() => parseWaitSeconds(input)).toThrow(ValidationError);
    },
  );

  test("inline sourcemap: uploads decoded map as a source_map with content", async () => {
    const jsPath = join(dir, "inline.js");
    const map = { version: 3, sources: ["a.ts"], names: [], mappings: "AAAA" };
    const dataUrl = `data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString("base64")}`;
    await writeFile(
      jsPath,
      `console.log(1)\n//# sourceMappingURL=${dataUrl}\n`,
    );

    const uploadSpy = vi
      .spyOn(sourcemapsApi, "uploadSourcemaps")
      .mockResolvedValue(undefined);
    try {
      const ctx = makeContext();
      await func.call(ctx, {}, dir);
      const files = uploadSpy.mock.calls[0]?.[0]?.files ?? [];
      expect(files).toHaveLength(2);
      const js = files.find((f) => f.type === "minified_source");
      const mapFile = files.find((f) => f.type === "source_map");
      // The source_map entry carries in-memory content (no .map on disk).
      expect(mapFile?.content).toBeInstanceOf(Buffer);
      // Both entries share the injected debug ID.
      expect(js?.debugId).toBeTruthy();
      expect(mapFile?.debugId).toBe(js?.debugId);
      // The uploaded map carries the injected debug ID.
      const uploaded = JSON.parse(
        // oxlint-disable-next-line no-unsafe-optional-chaining -- Existing test assumes the optional fixture is present.
        (mapFile?.content as Buffer).toString("utf-8"),
      );
      expect(uploaded.debug_id).toBe(js?.debugId);
    } finally {
      uploadSpy.mockRestore();
    }
  });

  test("--no-rewrite + inline map: uploads original map without debug ID", async () => {
    const jsPath = join(dir, "inline-norw.js");
    const map = { version: 3, sources: ["b.ts"], names: [], mappings: "BBBB" };
    const dataUrl = `data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString("base64")}`;
    await writeFile(
      jsPath,
      `console.log(1)\n//# sourceMappingURL=${dataUrl}\n`,
    );

    const uploadSpy = vi
      .spyOn(sourcemapsApi, "uploadSourcemaps")
      .mockResolvedValue(undefined);
    try {
      const ctx = makeContext();
      await func.call(ctx, { "no-rewrite": true }, dir);
      const files = uploadSpy.mock.calls[0]?.[0]?.files ?? [];
      expect(files).toHaveLength(2);
      const js = files.find((f) => f.type === "minified_source");
      const mapFile = files.find((f) => f.type === "source_map");
      // No debug ID injected — relying on release/URL matching.
      expect(js?.debugId).toBeUndefined();
      expect(mapFile?.debugId).toBeUndefined();
      // The source_map entry carries the original (un-injected) map content.
      expect(mapFile?.content).toBeInstanceOf(Buffer);
      const uploaded = JSON.parse(
        // oxlint-disable-next-line no-unsafe-optional-chaining -- Existing test assumes the optional fixture is present.
        (mapFile?.content as Buffer).toString("utf-8"),
      );
      expect(uploaded.version).toBe(3);
      expect(uploaded.debug_id).toBeUndefined();
    } finally {
      uploadSpy.mockRestore();
    }
  });

  test("--dist flag: passes dist to uploadSourcemaps", async () => {
    await mkdir(join(dir, "_astro"));
    await writeFile(join(dir, "_astro", "app.js"), "console.log(1)\n");
    await writeFile(
      join(dir, "_astro", "app.js.map"),
      JSON.stringify({
        version: 3,
        sources: ["app.ts"],
        names: [],
        mappings: "",
      }),
    );

    const uploadSpy = vi
      .spyOn(sourcemapsApi, "uploadSourcemaps")
      .mockResolvedValue(undefined);
    try {
      const ctx = makeContext();
      await func.call(ctx, { release: "1.0.0", dist: "12345" }, dir);
      expect(uploadSpy).toHaveBeenCalledTimes(1);
      const callArgs = uploadSpy.mock.calls[0]?.[0];
      expect(callArgs?.dist).toBe("12345");
      expect(callArgs?.release).toBe("1.0.0");
    } finally {
      uploadSpy.mockRestore();
    }
  });

  test("--no-rewrite: uploads without injecting debug IDs", async () => {
    await mkdir(join(dir, "_astro"));
    const jsPath = join(dir, "_astro", "app.js");
    const mapPath = join(dir, "_astro", "app.js.map");
    const originalJs = "console.log(1)\n";
    await writeFile(jsPath, originalJs);
    await writeFile(
      mapPath,
      JSON.stringify({
        version: 3,
        sources: ["app.ts"],
        names: [],
        mappings: "",
      }),
    );

    const uploadSpy = vi
      .spyOn(sourcemapsApi, "uploadSourcemaps")
      .mockResolvedValue(undefined);
    try {
      const ctx = makeContext();
      await func.call(ctx, { "no-rewrite": true }, dir);
      expect(uploadSpy).toHaveBeenCalledTimes(1);
      const callArgs = uploadSpy.mock.calls[0]?.[0];
      // A pair that carries no debug ID uploads without one
      for (const file of callArgs?.files ?? []) {
        expect(file.debugId).toBeUndefined();
      }
      // JS file should not have been modified
      const afterJs = await readFile(jsPath, "utf-8");
      expect(afterJs).toBe(originalJs);
      expect(afterJs).not.toContain("_sentryDebugIds");
    } finally {
      uploadSpy.mockRestore();
    }
  });

  // getsentry/toolkit#2500: Turbopack and bundler plugins write the ID into
  // the files themselves, and `--no-rewrite` must still send it, or a bundle
  // without `--release` is rejected.
  const existingId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const plainMap = { version: 3, sources: ["app.ts"], names: [], mappings: "" };
  test.each([
    {
      name: "JS comment only",
      js: `console.log(1)\n//# sourceMappingURL=app.js.map\n//# debugId=${existingId}\n`,
      map: plainMap,
    },
    {
      name: "JS comment in simple uppercase form",
      js: `console.log(1)\n//# debugId=${existingId.replaceAll("-", "").toUpperCase()}\n`,
      map: plainMap,
    },
    {
      name: "map debug_id only",
      js: "console.log(1)\n",
      map: { ...plainMap, debug_id: existingId },
    },
    {
      name: "map debugId only",
      js: "console.log(1)\n",
      map: { ...plainMap, debugId: existingId },
    },
  ])(
    "--no-rewrite: sends the existing debug ID ($name), files untouched",
    async ({ js, map }) => {
      const jsPath = join(dir, "app.js");
      const mapPath = join(dir, "app.js.map");
      const mapJson = JSON.stringify(map);
      await writeFile(jsPath, js);
      await writeFile(mapPath, mapJson);

      const uploadSpy = vi
        .spyOn(sourcemapsApi, "uploadSourcemaps")
        .mockResolvedValue(undefined);
      try {
        const ctx = makeContext();
        await func.call(ctx, { "no-rewrite": true }, dir);
        const files = uploadSpy.mock.calls[0]?.[0]?.files ?? [];
        expect(files.map((f) => [f.type, f.debugId])).toEqual([
          ["minified_source", existingId],
          ["source_map", existingId],
        ]);
        expect(await readFile(jsPath, "utf-8")).toBe(js);
        expect(await readFile(mapPath, "utf-8")).toBe(mapJson);
      } finally {
        uploadSpy.mockRestore();
      }
    },
  );

  test("--no-rewrite + inline map: sends the map's existing debug ID", async () => {
    const jsPath = join(dir, "inline-norw-id.js");
    const map = { ...plainMap, debug_id: existingId };
    const dataUrl = `data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString("base64")}`;
    const js = `console.log(1)\n//# sourceMappingURL=${dataUrl}\n`;
    await writeFile(jsPath, js);

    const uploadSpy = vi
      .spyOn(sourcemapsApi, "uploadSourcemaps")
      .mockResolvedValue(undefined);
    try {
      const ctx = makeContext();
      await func.call(ctx, { "no-rewrite": true }, dir);
      const files = uploadSpy.mock.calls[0]?.[0]?.files ?? [];
      expect(files.map((f) => [f.type, f.debugId])).toEqual([
        ["minified_source", existingId],
        ["source_map", existingId],
      ]);
      expect(await readFile(jsPath, "utf-8")).toBe(js);
    } finally {
      uploadSpy.mockRestore();
    }
  });

  // getsentry/toolkit#2595: a bundler plugin can leave only its runtime
  // snippet in the output, with no comment and no map ID. `--no-rewrite` must
  // send the ID the snippet registers, which is the one events carry.
  test.each([
    {
      name: "plugin snippet",
      js: `${getDebugIdSnippet(existingId)}\nconsole.log(1)\n//# sourceMappingURL=app.js.map\n`,
    },
    {
      name: "Oxc-minified snippet",
      js: `(function(){try{var e=typeof globalThis<\`u\`?globalThis:{},t=new e.Error().stack;t&&(e._sentryDebugIds=e._sentryDebugIds||{},e._sentryDebugIds[t]=\`${existingId}\`)}catch{}})();\nconsole.log(1)\n`,
    },
  ])(
    "--no-rewrite: sends the debug ID the bundle registers ($name), files untouched",
    async ({ js }) => {
      const jsPath = join(dir, "app.js");
      const mapPath = join(dir, "app.js.map");
      const mapJson = JSON.stringify(plainMap);
      await writeFile(jsPath, js);
      await writeFile(mapPath, mapJson);

      const uploadSpy = vi
        .spyOn(sourcemapsApi, "uploadSourcemaps")
        .mockResolvedValue(undefined);
      try {
        const ctx = makeContext();
        await func.call(ctx, { "no-rewrite": true }, dir);
        const files = uploadSpy.mock.calls[0]?.[0]?.files ?? [];
        expect(files.map((f) => [f.type, f.debugId])).toEqual([
          ["minified_source", existingId],
          ["source_map", existingId],
        ]);
        expect(await readFile(jsPath, "utf-8")).toBe(js);
        expect(await readFile(mapPath, "utf-8")).toBe(mapJson);
      } finally {
        uploadSpy.mockRestore();
      }
    },
  );

  test("--no-rewrite + inline map: sends the debug ID the bundle registers", async () => {
    const jsPath = join(dir, "inline-norw-registered.js");
    const dataUrl = `data:application/json;base64,${Buffer.from(JSON.stringify(plainMap)).toString("base64")}`;
    const js = `${getDebugIdSnippet(existingId)}\nconsole.log(1)\n//# sourceMappingURL=${dataUrl}\n`;
    await writeFile(jsPath, js);

    const uploadSpy = vi
      .spyOn(sourcemapsApi, "uploadSourcemaps")
      .mockResolvedValue(undefined);
    try {
      const ctx = makeContext();
      await func.call(ctx, { "no-rewrite": true }, dir);
      const files = uploadSpy.mock.calls[0]?.[0]?.files ?? [];
      expect(files.map((f) => [f.type, f.debugId])).toEqual([
        ["minified_source", existingId],
        ["source_map", existingId],
      ]);
      expect(await readFile(jsPath, "utf-8")).toBe(js);
    } finally {
      uploadSpy.mockRestore();
    }
  });

  test("--no-rewrite: sends no debug ID when the bundle registers two", async () => {
    const otherId = "99999999-8888-4777-9666-555555555555";
    await writeFile(
      join(dir, "app.js"),
      `${getDebugIdSnippet(existingId)}\n${getDebugIdSnippet(otherId)}\nconsole.log(1)\n`,
    );
    await writeFile(join(dir, "app.js.map"), JSON.stringify(plainMap));

    const uploadSpy = vi
      .spyOn(sourcemapsApi, "uploadSourcemaps")
      .mockResolvedValue(undefined);
    try {
      const ctx = makeContext();
      await func.call(ctx, { "no-rewrite": true }, dir);
      expect(uploadSpy).toHaveBeenCalledTimes(1);
      for (const file of uploadSpy.mock.calls[0]?.[0]?.files ?? []) {
        expect(file.debugId).toBeUndefined();
      }
    } finally {
      uploadSpy.mockRestore();
    }
  });

  test("--ext: discovers files with custom extensions", async () => {
    await writeFile(join(dir, "app.ts"), "console.log(1)\n");
    await writeFile(
      join(dir, "app.ts.map"),
      JSON.stringify({
        version: 3,
        sources: ["app.ts"],
        names: [],
        mappings: "",
      }),
    );
    // A .js file that should NOT be discovered when --ext is .ts
    await writeFile(join(dir, "other.js"), "console.log(2)\n");

    const uploadSpy = vi
      .spyOn(sourcemapsApi, "uploadSourcemaps")
      .mockResolvedValue(undefined);
    try {
      const ctx = makeContext();
      await func.call(ctx, { ext: ".ts" }, dir);
      expect(uploadSpy).toHaveBeenCalledTimes(1);
      const callArgs = uploadSpy.mock.calls[0]?.[0];
      expect(callArgs?.files).toHaveLength(2);
      const urls = callArgs?.files.map((f) => f.url);
      expect(urls?.some((u) => u.includes("app.ts"))).toBe(true);
      expect(urls?.some((u) => u.includes("other.js"))).toBe(false);
    } finally {
      uploadSpy.mockRestore();
    }
  });

  test("--ignore: excludes matching files from upload", async () => {
    await mkdir(join(dir, "vendor"));
    // File that should be excluded
    await writeFile(join(dir, "vendor", "lib.js"), "console.log(1)\n");
    await writeFile(
      join(dir, "vendor", "lib.js.map"),
      JSON.stringify({ version: 3, sources: [], names: [], mappings: "" }),
    );
    // File that should be included
    await writeFile(join(dir, "app.js"), "console.log(2)\n");
    await writeFile(
      join(dir, "app.js.map"),
      JSON.stringify({ version: 3, sources: [], names: [], mappings: "" }),
    );

    const uploadSpy = vi
      .spyOn(sourcemapsApi, "uploadSourcemaps")
      .mockResolvedValue(undefined);
    try {
      const ctx = makeContext();
      await func.call(ctx, { ignore: "vendor/**" }, dir);
      expect(uploadSpy).toHaveBeenCalledTimes(1);
      const callArgs = uploadSpy.mock.calls[0]?.[0];
      // Only app.js pair should be uploaded (2 files: .js + .map)
      expect(callArgs?.files).toHaveLength(2);
      const urls = callArgs?.files.map((f) => f.url);
      expect(urls?.some((u) => u.includes("app.js"))).toBe(true);
      expect(urls?.some((u) => u.includes("vendor"))).toBe(false);
    } finally {
      uploadSpy.mockRestore();
    }
  });

  test("--ignore-file: reads patterns from a file", async () => {
    await mkdir(join(dir, "vendor"));
    await writeFile(join(dir, "vendor", "lib.js"), "console.log(1)\n");
    await writeFile(
      join(dir, "vendor", "lib.js.map"),
      JSON.stringify({ version: 3, sources: [], names: [], mappings: "" }),
    );
    await writeFile(join(dir, "app.js"), "console.log(2)\n");
    await writeFile(
      join(dir, "app.js.map"),
      JSON.stringify({ version: 3, sources: [], names: [], mappings: "" }),
    );
    // Write an ignore file
    const ignoreFilePath = join(dir, ".sourcemapignore");
    await writeFile(ignoreFilePath, "vendor/\n");

    const uploadSpy = vi
      .spyOn(sourcemapsApi, "uploadSourcemaps")
      .mockResolvedValue(undefined);
    try {
      const ctx = makeContext();
      await func.call(ctx, { "ignore-file": ignoreFilePath }, dir);
      expect(uploadSpy).toHaveBeenCalledTimes(1);
      const callArgs = uploadSpy.mock.calls[0]?.[0];
      expect(callArgs?.files).toHaveLength(2);
      const urls = callArgs?.files.map((f) => f.url);
      expect(urls?.some((u) => u.includes("app.js"))).toBe(true);
      expect(urls?.some((u) => u.includes("vendor"))).toBe(false);
    } finally {
      uploadSpy.mockRestore();
    }
  });

  describe("glob target", () => {
    const emptyMap = JSON.stringify({
      version: 3,
      sources: [],
      names: [],
      mappings: "",
    });

    /** Write `<rel>.js` and `<rel>.js.map` under `dir`. */
    async function writePair(rel: string): Promise<void> {
      await mkdir(join(dir, rel, ".."), { recursive: true });
      await writeFile(join(dir, `${rel}.js`), "console.log(1)\n");
      await writeFile(join(dir, `${rel}.js.map`), emptyMap);
    }

    /** Run the upload and return the uploaded artifact URLs. */
    async function uploadedUrls(target: string): Promise<string[]> {
      const uploadSpy = vi
        .spyOn(sourcemapsApi, "uploadSourcemaps")
        .mockResolvedValue(undefined);
      try {
        await func.call(makeContext(), {}, target);
        return (uploadSpy.mock.calls[0]?.[0]?.files ?? []).map((f) => f.url);
      } finally {
        uploadSpy.mockRestore();
      }
    }

    test("uploads every pair under the glob's base directory", async () => {
      await writePair("static/chunks/app");
      await writePair("server/page");

      const urls = await uploadedUrls(join(dir, "static", "**"));

      expect(urls.sort()).toEqual(["~/chunks/app.js", "~/chunks/app.js.map"]);
    });

    test("filters pairs by the glob, matching JS or map files", async () => {
      await writePair("static/app");
      await writePair("static/vendor");

      expect(await uploadedUrls(join(dir, "static", "app*.js"))).toEqual([
        "~/app.js",
        "~/app.js.map",
      ]);
      expect(await uploadedUrls(join(dir, "static", "**", "app*.map"))).toEqual(
        ["~/app.js", "~/app.js.map"],
      );
    });

    test("matches hidden directories only when the glob names them", async () => {
      await writePair("app/.next/static/chunk");
      await writePair("app/dist/main");

      expect(
        (await uploadedUrls(join(dir, "**", ".next", "**"))).sort(),
      ).toEqual([
        "~/app/.next/static/chunk.js",
        "~/app/.next/static/chunk.js.map",
      ]);
      expect((await uploadedUrls(join(dir, "**", "*.js"))).sort()).toEqual([
        "~/app/dist/main.js",
        "~/app/dist/main.js.map",
      ]);
    });

    test("a directory whose name looks like a glob is used as-is", async () => {
      await writePair("[locale]/page");

      const urls = await uploadedUrls(join(dir, "[locale]"));

      expect(urls.sort()).toEqual(["~/page.js", "~/page.js.map"]);
    });

    test("missing glob base: reports the base directory", async () => {
      await expect(
        func.call(makeContext(), {}, join(dir, "missing", "**")),
      ).rejects.toThrow(`Directory '${join(dir, "missing")}' does not exist.`);
    });

    test("missing glob base with --allow-empty: skips the base directory", async () => {
      const ctx = makeContext();
      await func.call(ctx, { "allow-empty": true }, join(dir, "missing", "**"));
      expect(ctx.stdout.write.mock.calls.join("")).toMatch(
        /Files uploaded\W+0/,
      );
      expect(ctx.stderr.write.mock.calls.join("")).toContain(
        `Directory '${join(dir, "missing")}' does not exist`,
      );
    });

    test("glob that matches no pairs: throws the zero-pairs error", async () => {
      await writePair("static/app");

      await expect(
        func.call(makeContext(), {}, join(dir, "static", "*.mjs")),
      ).rejects.toThrow(/contains no JS or sourcemap files/);
    });
  });

  test("--ignore-file with non-existent file: throws ValidationError", async () => {
    await writeFile(join(dir, "app.js"), "console.log(1)\n");
    await writeFile(
      join(dir, "app.js.map"),
      JSON.stringify({ version: 3, sources: [], names: [], mappings: "" }),
    );
    const ctx = makeContext();
    try {
      await func.call(ctx, { "ignore-file": join(dir, "nonexistent") }, dir);
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as Error).message).toContain("does not exist");
    }
  });

  test("--strip-prefix: removes explicit prefix from uploaded URLs", async () => {
    await mkdir(join(dir, "static", "js"), { recursive: true });
    await writeFile(join(dir, "static", "js", "app.js"), "console.log(1)\n");
    await writeFile(
      join(dir, "static", "js", "app.js.map"),
      JSON.stringify({ version: 3, sources: [], names: [], mappings: "" }),
    );

    const uploadSpy = vi
      .spyOn(sourcemapsApi, "uploadSourcemaps")
      .mockResolvedValue(undefined);
    try {
      const ctx = makeContext();
      await func.call(ctx, { "strip-prefix": ["static/js/"] }, dir);
      expect(uploadSpy).toHaveBeenCalledTimes(1);
      const callArgs = uploadSpy.mock.calls[0]?.[0];
      const urls = callArgs?.files.map((f) => f.url);
      // Prefix stripped: "~/app.js" instead of "~/static/js/app.js"
      expect(urls).toContain("~/app.js");
      expect(urls).toContain("~/app.js.map");
    } finally {
      uploadSpy.mockRestore();
    }
  });

  test("--strip-common-prefix: auto-strips shared directory prefix", async () => {
    await mkdir(join(dir, "build", "output"), { recursive: true });
    await writeFile(
      join(dir, "build", "output", "main.js"),
      "console.log(1)\n",
    );
    await writeFile(
      join(dir, "build", "output", "main.js.map"),
      JSON.stringify({ version: 3, sources: [], names: [], mappings: "" }),
    );
    await writeFile(
      join(dir, "build", "output", "vendor.js"),
      "console.log(2)\n",
    );
    await writeFile(
      join(dir, "build", "output", "vendor.js.map"),
      JSON.stringify({ version: 3, sources: [], names: [], mappings: "" }),
    );

    const uploadSpy = vi
      .spyOn(sourcemapsApi, "uploadSourcemaps")
      .mockResolvedValue(undefined);
    try {
      const ctx = makeContext();
      await func.call(ctx, { "strip-common-prefix": true }, dir);
      expect(uploadSpy).toHaveBeenCalledTimes(1);
      const callArgs = uploadSpy.mock.calls[0]?.[0];
      const urls = callArgs?.files.map((f) => f.url);
      // Common prefix "build/output/" stripped: "~/main.js", "~/vendor.js"
      expect(urls).toContain("~/main.js");
      expect(urls).toContain("~/vendor.js");
      expect(urls?.some((u) => u.includes("build"))).toBe(false);
    } finally {
      uploadSpy.mockRestore();
    }
  });

  /** Sources of the uploaded map, read the way the artifact bundle reads it. */
  async function uploadedSources(
    files: sourcemapsApi.ArtifactFile[] | undefined,
    url?: string,
  ): Promise<unknown> {
    const mapFile = files?.find(
      (f) => f.type === "source_map" && (url === undefined || f.url === url),
    );
    if (!mapFile) {
      throw new Error("no source_map artifact uploaded");
    }
    const json = mapFile.content ?? (await readFile(mapFile.path));
    return JSON.parse(json.toString("utf-8")).sources;
  }

  test("--strip-prefix: strips sources inside the uploaded map (Wrangler ../src)", async () => {
    const mapPath = join(dir, "index.js.map");
    await writeFile(join(dir, "index.js"), "console.log(1)\n");
    await writeFile(
      mapPath,
      JSON.stringify({
        version: 3,
        sources: ["../src/index.ts", "../node_modules/hono/dist/index.js"],
        names: [],
        mappings: "AAAA",
      }),
    );

    const uploadSpy = vi
      .spyOn(sourcemapsApi, "uploadSourcemaps")
      .mockResolvedValue(undefined);
    try {
      await func.call(makeContext(), { "strip-prefix": [".."] }, dir);
      const files = uploadSpy.mock.calls[0]?.[0]?.files;
      expect(await uploadedSources(files)).toEqual([
        "src/index.ts",
        "node_modules/hono/dist/index.js",
      ]);
      // Only the uploaded copy changes, as in sentry-cli v2.
      const onDisk = JSON.parse(await readFile(mapPath, "utf-8"));
      expect(onDisk.sources).toEqual([
        "../src/index.ts",
        "../node_modules/hono/dist/index.js",
      ]);
    } finally {
      uploadSpy.mockRestore();
    }
  });

  test("--strip-common-prefix: strips the common absolute sources prefix of an inline map", async () => {
    const map = {
      version: 3,
      sources: ["/home/ci/app/src/a.ts", "/home/ci/app/src/lib/b.ts"],
      names: [],
      mappings: "AAAA",
    };
    const dataUrl = `data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString("base64")}`;
    await writeFile(
      join(dir, "inline.js"),
      `console.log(1)\n//# sourceMappingURL=${dataUrl}\n`,
    );

    const uploadSpy = vi
      .spyOn(sourcemapsApi, "uploadSourcemaps")
      .mockResolvedValue(undefined);
    try {
      await func.call(makeContext(), { "strip-common-prefix": true }, dir);
      const files = uploadSpy.mock.calls[0]?.[0]?.files;
      expect(await uploadedSources(files)).toEqual(["a.ts", "lib/b.ts"]);
    } finally {
      uploadSpy.mockRestore();
    }
  });

  test("--strip-prefix + --no-rewrite: strips sources in the uploaded copy only", async () => {
    const jsPath = join(dir, "index.js");
    const mapPath = join(dir, "index.js.map");
    await writeFile(jsPath, "console.log(1)\n");
    await writeFile(
      mapPath,
      JSON.stringify({
        version: 3,
        sources: ["../src/index.ts"],
        names: [],
        mappings: "AAAA",
      }),
    );

    const uploadSpy = vi
      .spyOn(sourcemapsApi, "uploadSourcemaps")
      .mockResolvedValue(undefined);
    try {
      await func.call(
        makeContext(),
        { "strip-prefix": [".."], "no-rewrite": true },
        dir,
      );
      const files = uploadSpy.mock.calls[0]?.[0]?.files;
      expect(await uploadedSources(files)).toEqual(["src/index.ts"]);
      // --no-rewrite still leaves both files on disk untouched.
      expect(await readFile(jsPath, "utf-8")).toBe("console.log(1)\n");
      expect(JSON.parse(await readFile(mapPath, "utf-8")).sources).toEqual([
        "../src/index.ts",
      ]);
    } finally {
      uploadSpy.mockRestore();
    }
  });

  test("--strip-prefix: repeatable, the first matching prefix wins", async () => {
    await mkdir(join(dir, "static", "js"), { recursive: true });
    await mkdir(join(dir, "workers"), { recursive: true });
    await writeFile(join(dir, "static", "js", "app.js"), "console.log(1)\n");
    await writeFile(
      join(dir, "static", "js", "app.js.map"),
      JSON.stringify({
        version: 3,
        sources: ["../src/app.ts", "webpack://app/src/util.ts"],
        names: [],
        mappings: "AAAA",
      }),
    );
    await writeFile(join(dir, "workers", "index.js"), "console.log(2)\n");
    await writeFile(
      join(dir, "workers", "index.js.map"),
      JSON.stringify({ version: 3, sources: [], names: [], mappings: "" }),
    );

    const uploadSpy = vi
      .spyOn(sourcemapsApi, "uploadSourcemaps")
      .mockResolvedValue(undefined);
    try {
      await func.call(
        makeContext(),
        {
          "strip-prefix": [
            "static/js",
            "static",
            "workers",
            "..",
            "webpack://app",
          ],
        },
        dir,
      );
      const files = uploadSpy.mock.calls[0]?.[0]?.files;
      const urls = files?.map((f) => f.url);
      expect(urls).toEqual(
        expect.arrayContaining(["~/app.js", "~/app.js.map", "~/index.js"]),
      );
      expect(await uploadedSources(files, "~/app.js.map")).toEqual([
        "src/app.ts",
        "src/util.ts",
      ]);
    } finally {
      uploadSpy.mockRestore();
    }
  });

  test("--strip-prefix + --strip-common-prefix: explicit prefixes first, then the common prefix", async () => {
    await mkdir(join(dir, "build", "assets", "js"), { recursive: true });
    for (const name of ["main", "vendor"]) {
      await writeFile(
        join(dir, "build", "assets", "js", `${name}.js`),
        "console.log(1)\n",
      );
      await writeFile(
        join(dir, "build", "assets", "js", `${name}.js.map`),
        JSON.stringify({
          version: 3,
          sources: [
            "../src/a.ts",
            "/home/ci/app/src/b.ts",
            "/home/ci/app/c.ts",
          ],
          names: [],
          mappings: "AAAA",
        }),
      );
    }

    const uploadSpy = vi
      .spyOn(sourcemapsApi, "uploadSourcemaps")
      .mockResolvedValue(undefined);
    try {
      await func.call(
        makeContext(),
        { "strip-prefix": ["build", ".."], "strip-common-prefix": true },
        dir,
      );
      const files = uploadSpy.mock.calls[0]?.[0]?.files;
      // "build/" first, then the common "assets/js/" of what's left.
      expect(files?.map((f) => f.url).sort()).toEqual([
        "~/main.js",
        "~/main.js.map",
        "~/vendor.js",
        "~/vendor.js.map",
      ]);
      // ".." first, then the common "/home/ci/app" of the absolute sources.
      expect(await uploadedSources(files)).toEqual([
        "src/a.ts",
        "src/b.ts",
        "c.ts",
      ]);
    } finally {
      uploadSpy.mockRestore();
    }
  });

  test("sourceMappingURL: last directive wins over earlier ones", async () => {
    // Simulates a concatenated bundle with two directives in the tail.
    // No convention map (concat.js.map) exists, so discovery falls back
    // to sourceMappingURL. The last directive should win.
    await writeFile(
      join(dir, "concat.js"),
      "console.log(1)\n" +
        "//# sourceMappingURL=wrong.js.map\n" +
        "console.log(2)\n" +
        "//# sourceMappingURL=correct.js.map\n",
    );
    await writeFile(
      join(dir, "correct.js.map"),
      JSON.stringify({ version: 3, sources: [], names: [], mappings: "" }),
    );
    // wrong.js.map also exists — but the last directive should win
    await writeFile(
      join(dir, "wrong.js.map"),
      JSON.stringify({ version: 3, sources: [], names: [], mappings: "" }),
    );

    const uploadSpy = vi
      .spyOn(sourcemapsApi, "uploadSourcemaps")
      .mockResolvedValue(undefined);
    try {
      const ctx = makeContext();
      await func.call(ctx, {}, dir);
      expect(uploadSpy).toHaveBeenCalledTimes(1);
      const callArgs = uploadSpy.mock.calls[0]?.[0];
      // Should have paired concat.js with correct.js.map (last directive)
      const urls = callArgs?.files.map((f) => f.url);
      expect(urls?.some((u) => u.includes("correct.js.map"))).toBe(true);
      expect(urls?.some((u) => u.includes("wrong.js.map"))).toBe(false);
    } finally {
      uploadSpy.mockRestore();
    }
  });

  test.each([
    { mapKind: "external", idSource: "comment and map" },
    { mapKind: "external", idSource: "map only" },
    { mapKind: "inline", idSource: "comment and map" },
    { mapKind: "inline", idSource: "map only" },
  ])(
    "$mapKind map with ID in $idSource: uploads runtime registration and shifted mappings once",
    async ({ mapKind, idSource }) => {
      const debugId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
      const jsPath = join(dir, "app.js");
      const mapPath = join(dir, "app.js.map");
      const map = JSON.stringify({
        version: 3,
        sources: ["app.ts"],
        sourcesContent: ["globalThis.completed = true;"],
        names: [],
        mappings: "AAAA",
        debug_id: debugId,
      });
      const mapUrl =
        mapKind === "inline"
          ? `data:application/json;base64,${Buffer.from(map).toString("base64")}`
          : "app.js.map";
      const comment =
        idSource === "comment and map" ? `//# debugId=${debugId}\n` : "";
      await writeFile(
        jsPath,
        `globalThis.completed = true;\n${comment}//# sourceMappingURL=${mapUrl}\n`,
      );
      if (mapKind === "external") {
        await writeFile(mapPath, map);
      }

      const uploadSpy = vi
        .spyOn(sourcemapsApi, "uploadSourcemaps")
        .mockResolvedValue(undefined);
      try {
        const ctx = makeContext();
        await func.call(ctx, {}, dir);
        const files = uploadSpy.mock.calls[0]?.[0]?.files ?? [];
        expect(files).toHaveLength(2);
        const jsFile = files.find((file) => file.type === "minified_source");
        const mapFile = files.find((file) => file.type === "source_map");
        expect(jsFile?.path).toBe(jsPath);
        expect(jsFile?.debugId).toBe(debugId);
        expect(mapFile?.debugId).toBe(debugId);

        const uploadedJs = await readFile(jsPath, "utf-8");
        const runtime: {
          _sentryDebugIds?: Record<string, string>;
          completed?: boolean;
        } = {};
        runInNewContext(uploadedJs, runtime);
        expect(runtime.completed).toBe(true);
        expect(Object.values(runtime._sentryDebugIds ?? {})).toEqual([debugId]);
        const uploadedMap =
          mapFile?.content?.toString("utf-8") ??
          (await readFile(mapPath, "utf-8"));
        expect(JSON.parse(uploadedMap)).toMatchObject({
          debug_id: debugId,
          debugId,
          mappings: ";AAAA",
        });

        await func.call(ctx, {}, dir);
        expect(uploadSpy).toHaveBeenCalledTimes(2);
        expect(await readFile(jsPath, "utf-8")).toBe(uploadedJs);
        const secondMap = uploadSpy.mock.calls[1]?.[0]?.files.find(
          (file) => file.type === "source_map",
        );
        expect(
          secondMap?.content?.toString("utf-8") ??
            (await readFile(mapPath, "utf-8")),
        ).toBe(uploadedMap);
      } finally {
        uploadSpy.mockRestore();
      }
    },
  );

  test("pre-existing map debug ID: uploaded on both entries, files untouched", async () => {
    // What a bundler plugin running with `sourcemaps.disable: 'disable-upload'`
    // emits: the ID lives on the map, and the bundle is left alone so its
    // subresource-integrity hash stays valid.
    const pluginId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const jsPath = join(dir, "app.js");
    const mapPath = join(dir, "app.js.map");
    const js = `${getDebugIdSnippet(pluginId)}\nconsole.log(1)\n//# sourceMappingURL=app.js.map\n`;
    const map = JSON.stringify({
      version: 3,
      sources: ["app.ts"],
      names: [],
      mappings: ";AAAA",
      debug_id: pluginId,
    });
    await writeFile(jsPath, js);
    await writeFile(mapPath, map);

    const uploadSpy = vi
      .spyOn(sourcemapsApi, "uploadSourcemaps")
      .mockResolvedValue(undefined);
    try {
      const ctx = makeContext();
      await func.call(ctx, {}, dir);
      const files = uploadSpy.mock.calls[0]?.[0]?.files ?? [];
      expect(files).toHaveLength(2);
      expect(files.find((f) => f.type === "minified_source")?.debugId).toBe(
        pluginId,
      );
      expect(files.find((f) => f.type === "source_map")?.debugId).toBe(
        pluginId,
      );
      expect(await readFile(jsPath, "utf-8")).toBe(js);
      expect(await readFile(mapPath, "utf-8")).toBe(map);
    } finally {
      uploadSpy.mockRestore();
    }
  });

  test("wasm pair: uploads module and map under the build_id", async () => {
    await writeWasmPair(dir, "app", WASM_DEBUG_ID);

    const uploadSpy = vi
      .spyOn(sourcemapsApi, "uploadSourcemaps")
      .mockResolvedValue(undefined);
    try {
      const ctx = makeContext();
      await func.call(ctx, {}, dir);
      const files = uploadSpy.mock.calls[0]?.[0]?.files ?? [];
      expect(files).toHaveLength(2);
      const wasm = files.find((f) => f.type === "minified_source");
      const map = files.find((f) => f.type === "source_map");
      expect(wasm?.url).toBe("~/app.wasm");
      expect(wasm?.sourcemapFilename).toBe("app.wasm.map");
      expect(map?.url).toBe("~/app.wasm.map");
      // Both sides carry the module's build_id as the debug ID.
      expect(wasm?.debugId).toBe(WASM_DEBUG_ID);
      expect(map?.debugId).toBe(WASM_DEBUG_ID);
    } finally {
      uploadSpy.mockRestore();
    }
  });

  test("glob target: uploads only the wasm pairs it matches", async () => {
    await mkdir(join(dir, "pkg"));
    await writeWasmPair(join(dir, "pkg"), "app", WASM_DEBUG_ID);
    await writeWasmPair(dir, "other", WASM_DEBUG_ID);

    const uploadSpy = vi
      .spyOn(sourcemapsApi, "uploadSourcemaps")
      .mockResolvedValue(undefined);
    try {
      const ctx = makeContext();
      await func.call(ctx, {}, `${dir}/pkg/**`);
      const files = uploadSpy.mock.calls[0]?.[0]?.files ?? [];
      expect(files.map((f) => f.url).sort()).toEqual([
        "~/app.wasm",
        "~/app.wasm.map",
      ]);
    } finally {
      uploadSpy.mockRestore();
    }
  });

  test("wasm pair alongside a JS pair: four artifact entries", async () => {
    await writeFile(join(dir, "app.js"), "console.log(1)\n");
    await writeFile(
      join(dir, "app.js.map"),
      JSON.stringify({ version: 3, sources: [], names: [], mappings: "" }),
    );
    await writeWasmPair(dir, "mod", WASM_DEBUG_ID);

    const uploadSpy = vi
      .spyOn(sourcemapsApi, "uploadSourcemaps")
      .mockResolvedValue(undefined);
    try {
      const ctx = makeContext();
      await func.call(ctx, {}, dir);
      const files = uploadSpy.mock.calls[0]?.[0]?.files ?? [];
      expect(files.map((f) => f.url).sort()).toEqual([
        "~/app.js",
        "~/app.js.map",
        "~/mod.wasm",
        "~/mod.wasm.map",
      ]);
    } finally {
      uploadSpy.mockRestore();
    }
  });

  test("a .wasm that is not a module is skipped; the JS pair still uploads", async () => {
    await writeFile(join(dir, "app.js"), "console.log(1)\n");
    await writeFile(
      join(dir, "app.js.map"),
      JSON.stringify({ version: 3, sources: [], names: [], mappings: "" }),
    );
    await writeFile(join(dir, "broken.wasm"), "<html>Not Found</html>");
    await writeFile(
      join(dir, "broken.wasm.map"),
      JSON.stringify({ version: 3, sources: [], names: [], mappings: "" }),
    );

    const uploadSpy = vi
      .spyOn(sourcemapsApi, "uploadSourcemaps")
      .mockResolvedValue(undefined);
    try {
      const ctx = makeContext();
      await func.call(ctx, {}, dir);
      const files = uploadSpy.mock.calls[0]?.[0]?.files ?? [];
      expect(files.map((f) => f.url).sort()).toEqual([
        "~/app.js",
        "~/app.js.map",
      ]);
    } finally {
      uploadSpy.mockRestore();
    }
  });

  test("fails like an empty directory when no wasm pair is usable", async () => {
    await writeFile(join(dir, "broken.wasm"), "<html>Not Found</html>");
    await writeFile(
      join(dir, "broken.wasm.map"),
      JSON.stringify({ version: 3, sources: [], names: [], mappings: "" }),
    );

    const uploadSpy = vi
      .spyOn(sourcemapsApi, "uploadSourcemaps")
      .mockResolvedValue(undefined);
    try {
      const ctx = makeContext();
      await expect(func.call(ctx, {}, dir)).rejects.toThrow(
        /1 wasm sourcemap pair\(s\).*none can be uploaded/,
      );
      // --allow-empty turns it into a no-op, with no upload either.
      await func.call(ctx, { "allow-empty": true }, dir);
      expect(uploadSpy).not.toHaveBeenCalled();
    } finally {
      uploadSpy.mockRestore();
    }
  });

  test("DWARF companions are not uploaded as sourcemap artifacts", async () => {
    await writeWasmPair(dir, "app", WASM_DEBUG_ID);
    await writeWasmPair(
      dir,
      "app.00000000000040008000000000000000.debug",
      WASM_DEBUG_ID,
    );

    const uploadSpy = vi
      .spyOn(sourcemapsApi, "uploadSourcemaps")
      .mockResolvedValue(undefined);
    try {
      const ctx = makeContext();
      await func.call(ctx, {}, dir);
      const urls = uploadSpy.mock.calls[0]?.[0]?.files.map((f) => f.url) ?? [];
      expect(urls.some((u) => u.includes("debug.wasm"))).toBe(false);
    } finally {
      uploadSpy.mockRestore();
    }
  });

  test("--no-rewrite + wasm pair: nothing written, id read off the module", async () => {
    const { wasmPath, mapPath } = await writeWasmPair(
      dir,
      "app",
      WASM_DEBUG_ID,
    );
    const mapBefore = await readFile(mapPath);
    const wasmBefore = await readFile(wasmPath);

    const uploadSpy = vi
      .spyOn(sourcemapsApi, "uploadSourcemaps")
      .mockResolvedValue(undefined);
    try {
      const ctx = makeContext();
      await func.call(ctx, { "no-rewrite": true }, dir);
      expect(await readFile(wasmPath)).toEqual(wasmBefore);
      expect(await readFile(mapPath)).toEqual(mapBefore);
      const files = uploadSpy.mock.calls[0]?.[0]?.files ?? [];
      expect(files.every((f) => f.debugId === WASM_DEBUG_ID)).toBe(true);
    } finally {
      uploadSpy.mockRestore();
    }
  });

  test("pre-existing inline map debug ID: uploaded on both entries", async () => {
    const pluginId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const jsPath = join(dir, "inline-plugin.js");
    const map = {
      version: 3,
      sources: ["a.ts"],
      names: [],
      mappings: ";AAAA",
      debug_id: pluginId,
    };
    const dataUrl = `data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString("base64")}`;
    const js = `${getDebugIdSnippet(pluginId)}\nconsole.log(1)\n//# sourceMappingURL=${dataUrl}\n`;
    await writeFile(jsPath, js);

    const uploadSpy = vi
      .spyOn(sourcemapsApi, "uploadSourcemaps")
      .mockResolvedValue(undefined);
    try {
      const ctx = makeContext();
      await func.call(ctx, {}, dir);
      const files = uploadSpy.mock.calls[0]?.[0]?.files ?? [];
      expect(files).toHaveLength(2);
      const mapFile = files.find((f) => f.type === "source_map");
      expect(files.find((f) => f.type === "minified_source")?.debugId).toBe(
        pluginId,
      );
      expect(mapFile?.debugId).toBe(pluginId);
      expect(
        // oxlint-disable-next-line no-unsafe-optional-chaining -- Existing test assumes the optional fixture is present.
        JSON.parse((mapFile?.content as Buffer).toString("utf-8")).debug_id,
      ).toBe(pluginId);
      expect(await readFile(jsPath, "utf-8")).toBe(js);
    } finally {
      uploadSpy.mockRestore();
    }
  });
});

describe("sourcemap upload command — waiting for processing", () => {
  useTestConfigDir("sourcemap-upload-wait-");

  let dir: string;
  let func: CmdFunc<UploadFuncArgs>;
  let originalFetch: typeof globalThis.fetch;
  let savedEnv: Record<string, string | undefined>;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "sentry-upload-wait-"));
    await writeFile(join(dir, "app.js"), "console.log(1)\n");
    await writeFile(
      join(dir, "app.js.map"),
      JSON.stringify({ version: 3, sources: [], names: [], mappings: "" }),
    );
    savedEnv = {
      SENTRY_ORG: process.env["SENTRY_ORG"],
      SENTRY_PROJECT: process.env["SENTRY_PROJECT"],
    };
    process.env["SENTRY_ORG"] = "test-org";
    process.env["SENTRY_PROJECT"] = "test-project";
    setAuthToken("test-token");
    setOrgRegion("test-org", "https://us.sentry.io");
    originalFetch = globalThis.fetch;
    func = (await uploadCommand.loader()) as unknown as CmdFunc<UploadFuncArgs>;
  });

  afterEach(async () => {
    globalThis.fetch = originalFetch;
    await rm(dir, { recursive: true, force: true });
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = v;
      }
    }
  });

  /**
   * Answer the chunk-upload options request, and each assemble request with
   * the next entry of `states` (the last one repeats). Returns the number of
   * assemble requests made so far.
   */
  function serveAssembleStates(
    states: { state: string; detail?: string }[],
  ): () => number {
    let assembleCalls = 0;
    globalThis.fetch = mockFetch(async (input, init) => {
      const req = new Request(input, init);
      let body: unknown = {};
      if (req.url.endsWith("/chunk-upload/")) {
        body = {
          url: "https://us.sentry.io/api/0/organizations/test-org/chunk-upload/",
          chunkSize: 8_388_608,
          chunksPerRequest: 64,
          maxRequestSize: 33_554_432,
          hashAlgorithm: "sha1",
          concurrency: 8,
          compression: [],
        };
      } else if (req.url.endsWith("/artifactbundle/assemble/")) {
        const next = states[Math.min(assembleCalls, states.length - 1)];
        assembleCalls += 1;
        body = { missingChunks: [], ...next };
      }
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    return () => assembleCalls;
  }

  test("in CI: fails when Sentry reports a processing error after accepting the bundle", async () => {
    const assembleCalls = serveAssembleStates([
      { state: "created" },
      { state: "error", detail: "Invalid source map" },
    ]);

    const error = await func
      .call(makeContext({ CI: "true" }), {}, dir)
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).message).toBe("Artifact bundle assembly failed");
    expect((error as ApiError).detail).toBe("Invalid source map");
    expect(assembleCalls()).toBe(2);
  });

  test("in CI: polls past created until Sentry reports ok", async () => {
    const assembleCalls = serveAssembleStates([
      { state: "created" },
      { state: "ok" },
    ]);

    await func.call(makeContext({ CI: "true" }), {}, dir);

    expect(assembleCalls()).toBe(2);
  });

  test("uploads a DEFLATE bundle with no wire codec even when zstd is offered", async () => {
    const uploads: {
      encoding: string | null;
      fields: string[];
      zip: Buffer;
    }[] = [];
    let assembleCalls = 0;
    globalThis.fetch = mockFetch(async (input, init) => {
      const req = new Request(input, init);
      let body: unknown = {};
      if (req.url.endsWith("/chunk-upload/") && req.method === "POST") {
        const form = await req.formData();
        const blob = form.get("file");
        uploads.push({
          encoding: req.headers.get("Content-Encoding"),
          fields: [...form.keys()],
          zip: Buffer.from(await (blob as Blob).arrayBuffer()),
        });
      } else if (req.url.endsWith("/chunk-upload/")) {
        body = {
          url: "https://us.sentry.io/api/0/organizations/test-org/chunk-upload/",
          chunkSize: 8_388_608,
          chunksPerRequest: 64,
          maxRequestSize: 33_554_432,
          hashAlgorithm: "sha1",
          concurrency: 8,
          compression: ["gzip", "zstd"],
        };
      } else if (req.url.endsWith("/artifactbundle/assemble/")) {
        const { chunks } = (await req.json()) as { chunks: string[] };
        assembleCalls += 1;
        body =
          assembleCalls === 1
            ? { state: "not_found", missingChunks: chunks }
            : { state: "ok", missingChunks: [] };
      }
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    await func.call(makeContext(), {}, dir);

    expect(uploads).toHaveLength(1);
    expect(uploads[0]?.encoding).toBeNull();
    expect(uploads[0]?.fields).toEqual(["file"]);
    // SYSB header (8 bytes), then the first local file header; its
    // compression method sits at offset 8: 8 = DEFLATE.
    expect(uploads[0]?.zip.subarray(0, 4).toString("ascii")).toBe("SYSB");
    expect(uploads[0]?.zip.readUInt16LE(16)).toBe(8);
  });

  test("outside CI: returns once Sentry accepts the bundle", async () => {
    const assembleCalls = serveAssembleStates([
      { state: "created" },
      { state: "error", detail: "Invalid source map" },
    ]);

    await func.call(makeContext(), {}, dir);

    expect(assembleCalls()).toBe(1);
  });

  describe("flag parsing", () => {
    const app = buildApplication(
      buildRouteMap({
        routes: { upload: uploadCommand },
        docs: { brief: "Test app" },
      }),
      // The CLI's scanner style, which `--no-wait` needs.
      { name: "test", scanner: { caseStyle: "allow-kebab-for-camel" } },
    );

    function makeRunContext(env: NodeJS.ProcessEnv) {
      const writer = { write: () => true };
      return {
        process: { stdout: writer, stderr: writer },
        stdout: writer,
        stderr: writer,
        cwd: dir,
        env,
      };
    }

    test.each<[string[], NodeJS.ProcessEnv, boolean, number]>([
      [["--wait"], {}, true, 300_000],
      [["--wait=600"], {}, true, 600_000],
      [["--wait=0"], {}, true, Number.POSITIVE_INFINITY],
      [["--no-wait"], { CI: "true" }, false, 300_000],
      [["--wait"], { CI: "true" }, true, 300_000],
    ])(
      "%o with env %o waits: %s",
      async (flags, env, expectedWait, expectedMaxWaitMs) => {
        const uploadSpy = vi
          .spyOn(sourcemapsApi, "uploadSourcemaps")
          .mockResolvedValue(undefined);
        try {
          // `--wait` before the directory must not consume it as a value.
          await run(
            app,
            ["upload", ...flags, dir],
            makeRunContext(env) as never,
          );
          expect(uploadSpy.mock.calls[0]?.[0]).toMatchObject({
            wait: expectedWait,
            maxWaitMs: expectedMaxWaitMs,
          });
        } finally {
          uploadSpy.mockRestore();
        }
      },
    );

    test.each([
      // A spaced value is not the limit: `600` becomes an extra positional.
      [["--wait", "600"]],
      [["--wait=ten"]],
    ])("%o fails without uploading", async (flags) => {
      const uploadSpy = vi
        .spyOn(sourcemapsApi, "uploadSourcemaps")
        .mockResolvedValue(undefined);
      try {
        await run(app, ["upload", ...flags, dir], makeRunContext({}) as never);
        expect(uploadSpy).not.toHaveBeenCalled();
      } finally {
        uploadSpy.mockRestore();
      }
    });
  });
});
