/**
 * Tests for `sentry debug-file check`.
 *
 * Uses Breakpad symbol files (a deterministic text format) as fixtures so the
 * tests need no committed binaries and run identically on every platform.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "@stricli/core";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { app } from "../../../src/app.js";
import type { SentryContext } from "../../../src/context.js";
import { useTestConfigDir } from "../../helpers.js";

useTestConfigDir("debug-files-check-");

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "df-check-test-"));
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

const BREAKPAD_FIXTURE = [
  "MODULE Linux x86_64 0F13A5DA412AFBF7C8662048F3294F3D0 example",
  "INFO CODE_ID DAA5130F2A41F7FBC8662048F3294F3D439CA7FF",
  "FUNC 1000 10 0 main",
  "1000 10 42 1",
].join("\n");

const KNOWN_DEBUG_ID = "0f13a5da-412a-fbf7-c866-2048f3294f3d";

/** Run `debug-file check` and capture stdout + exit code. */
async function runCheck(
  args: string[],
): Promise<{ output: string; exitCode: NodeJS.Process["exitCode"] }> {
  let output = "";
  const mockContext: SentryContext = {
    process: { ...process, exitCode: undefined },
    env: process.env,
    cwd: process.cwd(),
    homeDir: "/tmp",
    configDir: "/tmp",
    stdout: {
      write(data: string | Uint8Array) {
        output +=
          typeof data === "string" ? data : new TextDecoder().decode(data);
        return true;
      },
    },
    stderr: { write: () => true },
    stdin: process.stdin,
  };

  await run(app, ["debug-file", "check", ...args], mockContext);
  return { output, exitCode: mockContext.process.exitCode };
}

describe("sentry debug-file check", () => {
  test("prints debug id and metadata for a valid file", async () => {
    const path = join(tempDir, "example.sym");
    await writeFile(path, BREAKPAD_FIXTURE);

    const { output } = await runCheck([path]);
    expect(output).toContain(KNOWN_DEBUG_ID);
    expect(output).toContain("x86_64");
    expect(output).toContain("breakpad");
  });

  test("--json outputs structured data", async () => {
    const path = join(tempDir, "example.sym");
    await writeFile(path, BREAKPAD_FIXTURE);

    const { output } = await runCheck([path, "--json"]);
    const parsed = JSON.parse(output);
    expect(parsed).toHaveProperty("fileFormat", "breakpad");
    expect(parsed).toHaveProperty("usable", true);
    expect(parsed.objects[0]).toHaveProperty("debugId", KNOWN_DEBUG_ID);
    expect(parsed.objects[0]).toHaveProperty(
      "codeId",
      "daa5130f2a41f7fbc8662048f3294f3d439ca7ff",
    );
  });

  test("--json also prints the keys sentry-cli v3 printed", async () => {
    const path = join(tempDir, "example.sym");
    await writeFile(path, BREAKPAD_FIXTURE);

    const { output } = await runCheck([path, "--json"]);
    expect(JSON.parse(output)).toMatchObject({
      type: "breakpad",
      variants: [
        {
          debug_id: KNOWN_DEBUG_ID,
          code_id: "daa5130f2a41f7fbc8662048f3294f3d439ca7ff",
          arch: "x86_64",
        },
      ],
      features: "debug",
      is_usable: true,
      problem: null,
    });
  });

  test("rejects a nonexistent file", async () => {
    const { exitCode } = await runCheck([join(tempDir, "missing.sym")]);
    expect(exitCode).not.toBe(0);
  });

  test("rejects a directory", async () => {
    const { exitCode } = await runCheck([tempDir]);
    expect(exitCode).not.toBe(0);
  });

  test("rejects an unrecognized file", async () => {
    const path = join(tempDir, "garbage.bin");
    await writeFile(path, "this is not a debug information file");

    const { exitCode } = await runCheck([path]);
    expect(exitCode).not.toBe(0);
  });

  test("exits non-zero for a parseable but unusable file", async () => {
    // Nil debug id + a symbol: parses fine, but has no usable identifier,
    // so it is not usable for symbolication.
    const path = join(tempDir, "unusable.sym");
    await writeFile(
      path,
      "MODULE Linux x86_64 000000000000000000000000000000000 x\nPUBLIC 1000 0 sym",
    );

    const { output, exitCode } = await runCheck([path, "--json"]);
    expect(JSON.parse(output)).toMatchObject({
      usable: false,
      is_usable: false,
      problem: "missing debug identifier, likely stripped",
    });
    expect(exitCode).toBe(1);
  });

  // WebAssembly source maps

  /** Write `app.wasm.map` with these keys on top of a minimal version 3 map. */
  async function writeWasmMap(keys: Record<string, unknown> = {}) {
    const path = join(tempDir, "app.wasm.map");
    await writeFile(
      path,
      JSON.stringify({
        version: 3,
        sources: ["app.c"],
        mappings: "AAAA",
        ...keys,
      }),
    );
    return path;
  }

  test("reads a .wasm.map and its debug id, normalized", async () => {
    // Binaryen writes the module's build id as plain hex.
    const path = await writeWasmMap({
      debugId: KNOWN_DEBUG_ID.replaceAll("-", ""),
    });

    const { output, exitCode } = await runCheck([path, "--json"]);
    expect(JSON.parse(output)).toMatchObject({
      fileFormat: "wasmsourcemap",
      usable: true,
      objects: [
        {
          debugId: KNOWN_DEBUG_ID,
          codeId: null,
          arch: "wasm32",
          kind: "dbg",
          hasDebugInfo: true,
        },
      ],
      type: "wasmsourcemap",
      features: "debug",
      problem: null,
    });
    expect(exitCode ?? 0).toBe(0);
  });

  test("a .wasm.map without a debug id is usable", async () => {
    // The upload commands write the module's id into the map they send.
    const path = await writeWasmMap();

    const { output, exitCode } = await runCheck([path]);
    expect(output).toContain("wasmsourcemap");
    expect(output).not.toContain("not usable");
    expect(exitCode ?? 0).toBe(0);
  });

  test.each([
    [{ version: 2 }, "source map version 2; Sentry accepts version 3"],
    [
      { sections: [], mappings: undefined },
      "index map (with sections); Sentry accepts regular source maps",
    ],
    [{ mappings: "" }, "the source map has no mappings"],
  ])(
    "a .wasm.map Sentry rejects exits non-zero (%j)",
    async (keys, problem) => {
      const path = await writeWasmMap(keys);

      const json = await runCheck([path, "--json"]);
      expect(JSON.parse(json.output)).toMatchObject({ usable: false, problem });
      expect(json.exitCode).toBe(1);
      const human = await runCheck([path]);
      expect(human.output).toContain(problem);
    },
  );

  test("a JavaScript source map is not read as a WebAssembly one", async () => {
    const path = join(tempDir, "app.js.map");
    await writeFile(path, JSON.stringify({ version: 3, mappings: "AAAA" }));

    const { exitCode } = await runCheck([path]);
    expect(exitCode).not.toBe(0);
  });
});
