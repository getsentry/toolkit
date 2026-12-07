/**
 * Symbolication E2E Tests
 *
 * Uploads source maps and debug files with the real CLI to a mock Sentry,
 * then has a real Symbolicator fetch them from that mock the way Sentry has
 * it fetch them, and checks the frames come back symbolicated. Unit tests
 * check what the CLI writes; these check that Symbolicator can use it.
 */

import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createE2EContext, type E2EContext } from "../fixture.js";
import { cleanupTestDir, createTestConfigDir } from "../helpers.js";
import {
  apiRoutes,
  TEST_ORG,
  TEST_PROJECT,
  TEST_TOKEN,
} from "../mocks/routes.js";
import { createMockServer, type MockServer } from "../mocks/server.js";
import { createUploadStore, type UploadStore } from "../mocks/upload-store.js";
import {
  findSymbolicator,
  type Symbolicator,
  startSymbolicator,
} from "./symbolicator.js";

const FIXTURES = join(import.meta.dirname, "../fixtures/symbolication");

/** First bytes of a Hermes bytecode file. */
const HERMES_MAGIC = Buffer.from([
  0xc6, 0x1f, 0xbc, 0x03, 0xc1, 0x03, 0x19, 0x1f,
]);

const HERMES_DEBUG_ID = "5c9b1c2e-3f4a-4b6c-8d7e-9f0a1b2c3d4e";

/**
 * `libcrash.so` (built from `crash.c`) loads at this address in the test
 * crash. `crash_here` is at 0x1109 in the file, and its NULL store, on line 9
 * of `crash.c`, at 0x111f. Its debug ID comes from its GNU build ID
 * (cf09ff9a…), with the first three fields byte-swapped.
 */
const LIBCRASH_DEBUG_ID = "9aff09cf-f6b3-7516-1d8f-a743dadbd154";
const IMAGE_ADDR = 0x7f00_0000_0000;
const CRASH_HERE_STORE = 0x111f;

const found = await findSymbolicator();

describe.skipIf("skip" in found)(
  "skip" in found ? `symbolication (skipped: ${found.skip})` : "symbolication",
  () => {
    let testConfigDir: string;
    let workDir: string;
    let store: UploadStore;
    let mockServer: MockServer;
    let symbolicator: Symbolicator;
    let ctx: E2EContext;

    beforeAll(async () => {
      if (!("bin" in found)) {
        return;
      }
      testConfigDir = await createTestConfigDir("e2e-symbolication-");
      workDir = await mkdtemp(join(tmpdir(), "sentry-symbolication-"));
      store = createUploadStore();
      mockServer = createMockServer([...store.routes, ...apiRoutes], {
        validTokens: [TEST_TOKEN],
      });
      await mockServer.start();
      symbolicator = await startSymbolicator(found.bin);
      ctx = createE2EContext(testConfigDir, mockServer.url);
      await ctx.setAuthToken(TEST_TOKEN);
    }, 60_000);

    afterAll(async () => {
      await symbolicator.stop();
      mockServer.stop();
      if (workDir) {
        await rm(workDir, { recursive: true, force: true });
      }
      if (testConfigDir) {
        await cleanupTestDir(testConfigDir);
      }
    });

    /** A Symbolicator `sentry` source that points at a mock lookup endpoint. */
    function sentrySource(id: string, path: string) {
      return {
        type: "sentry",
        id,
        url: `${mockServer.url}${path}`,
        token: TEST_TOKEN,
      };
    }

    async function run(args: string[]) {
      const result = await ctx.run(args, {
        env: { SENTRY_ORG: TEST_ORG, SENTRY_PROJECT: TEST_PROJECT },
      });
      expect(result.exitCode, result.stderr).toBe(0);
      return result;
    }

    /** Minify `app.js` into `dir/<name>`, with a source map next to it. */
    async function minify(dir: string, name: string): Promise<string> {
      const outfile = join(dir, name);
      await build({
        entryPoints: [join(FIXTURES, "app.js")],
        outfile,
        bundle: true,
        minify: true,
        format: "esm",
        sourcemap: true,
        logLevel: "silent",
      });
      return outfile;
    }

    /**
     * Where the `throw` is in minified code (1-based). Read it after the upload:
     * the CLI injects a debug ID snippet that moves the code.
     */
    async function throwPosition(path: string) {
      const lines = (await readFile(path, "utf-8")).split("\n");
      const lineIndex = lines.findIndex((line) => line.includes("throw "));
      return {
        lineno: lineIndex + 1,
        colno: lines[lineIndex]!.indexOf("throw ") + 1,
      };
    }

    async function readDebugId(mapPath: string): Promise<string> {
      const map = JSON.parse(await readFile(mapPath, "utf-8")) as {
        debugId?: string;
        debug_id?: string;
      };
      const debugId = map.debugId ?? map.debug_id;
      expect(
        debugId,
        "the upload injects a debug ID into the map",
      ).toBeTruthy();
      return debugId!;
    }

    async function symbolicateJs(
      absPath: string,
      debugId: string,
      position: { lineno: number; colno: number },
    ) {
      const response = await symbolicator.request("/symbolicate-js", {
        source: sentrySource("sentry:js", store.jsLookupPath),
        modules: [{ type: "sourcemap", code_file: absPath, debug_id: debugId }],
        stacktraces: [{ frames: [{ abs_path: absPath, ...position }] }],
        allow_scraping: false,
        options: { apply_source_context: true },
      });
      expect(response.status).toBe("completed");
      return response;
    }

    test("a minified bundle maps back to its source", async () => {
      const dir = await mkdtemp(join(workDir, "js-"));
      const outfile = await minify(dir, "app.min.js");

      await run(["sourcemap", "upload", dir]);
      const debugId = await readDebugId(`${outfile}.map`);
      const position = await throwPosition(outfile);

      const response = await symbolicateJs(
        "app:///app.min.js",
        debugId,
        position,
      );
      expect(response.errors ?? []).toEqual([]);
      const [frame] = response.stacktraces[0]!.frames;
      expect(frame).toMatchObject({
        lineno: 5,
        context_line: '  throw new Error("symbolication-e2e");',
        data: { symbolicated: true, resolved_with: "debug-id" },
      });
      expect(frame!["abs_path"]).toMatch(/app\.js$/);
    });

    // Fails until getsentry/toolkit#2953 lands: the CLI uploads the bytecode
    // itself, which Symbolicator can't read as text, so it never applies the
    // map. Drop `.fails` with that change.
    test.fails("a Hermes bytecode bundle maps back to its source", async () => {
      const dir = await mkdtemp(join(workDir, "hermes-"));
      // React Native builds a JS bundle and map, then Hermes compiles the
      // bundle to bytecode and keeps the map. Sentry's Metro plugin has already
      // put the debug ID in the map, so the upload reads it from there. A Hermes
      // frame is line 1 at a bytecode offset; the composed map maps that offset.
      // Reusing the JS map's column as the "offset" is enough for Symbolicator.
      const outfile = await minify(dir, "index.android.js");
      const position = await throwPosition(outfile);
      const bundle = join(dir, "index.android.bundle");
      await writeFile(
        bundle,
        Buffer.concat([HERMES_MAGIC, Buffer.alloc(1024, 0x7f)]),
      );
      const map = JSON.parse(await readFile(`${outfile}.map`, "utf-8"));
      await writeFile(
        `${bundle}.map`,
        JSON.stringify({ ...map, debugId: HERMES_DEBUG_ID }),
      );
      await rm(outfile);
      await rm(`${outfile}.map`);

      // `react-native gradle` and `xcode` upload without injecting, as
      // bytecode can't take a JS snippet; `--no-rewrite` does the same here.
      await run([
        "sourcemap",
        "upload",
        dir,
        "--ext",
        "bundle",
        "--no-rewrite",
      ]);

      const response = await symbolicateJs(
        "app:///index.android.bundle",
        HERMES_DEBUG_ID,
        position,
      );
      expect(response.errors ?? []).toEqual([]);
      expect(response.stacktraces[0]!.frames[0]).toMatchObject({
        lineno: 5,
        data: { symbolicated: true },
      });
    });

    test("an ELF library with DWARF resolves to function and line", async () => {
      const dir = await mkdtemp(join(workDir, "native-"));
      const library = join(dir, "libcrash.so");
      await copyFile(join(FIXTURES, "libcrash.so"), library);

      await run(["debug-files", "upload", dir]);
      expect(store.difs.map((dif) => dif.debugId)).toEqual([LIBCRASH_DEBUG_ID]);

      const response = await symbolicator.request("/symbolicate", {
        sources: [sentrySource("sentry:project", store.difLookupPath)],
        modules: [
          {
            type: "elf",
            code_file: "/usr/lib/libcrash.so",
            debug_id: LIBCRASH_DEBUG_ID,
            image_addr: `0x${IMAGE_ADDR.toString(16)}`,
            image_size: 0x5000,
          },
        ],
        stacktraces: [
          {
            registers: {},
            frames: [
              {
                instruction_addr: `0x${(IMAGE_ADDR + CRASH_HERE_STORE).toString(16)}`,
              },
            ],
          },
        ],
      });

      expect(response.status).toBe("completed");
      expect(response.modules?.[0]).toMatchObject({ debug_status: "found" });
      expect(response.stacktraces[0]!.frames[0]).toMatchObject({
        function: "crash_here",
        lineno: 9,
        status: "symbolicated",
      });
    });
  },
);
