/**
 * Tests for `sentry sourcemap resolve` flag parsing.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildApplication, run } from "@stricli/core";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { resolveCommand } from "../../../src/commands/sourcemap/resolve.js";
import { buildRouteMap } from "../../../src/lib/route-map.js";

const app = buildApplication(
  buildRouteMap({
    routes: { resolve: resolveCommand },
    docs: { brief: "Test app" },
  }),
  { name: "test", scanner: { caseStyle: "allow-kebab-for-camel" } },
);

describe("sourcemap resolve --ignore-file", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "sentry-resolve-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("applies the patterns of every --ignore-file", async () => {
    await Promise.all(
      ["keep.js", "a.js", "b.js"].map((name) =>
        writeFile(join(dir, name), "console.log(1);\n"),
      ),
    );
    const ignoreA = join(dir, "a.ignore");
    const ignoreB = join(dir, "b.ignore");
    await writeFile(ignoreA, "a.js\n");
    await writeFile(ignoreB, "b.js\n");

    let output = "";
    const writer = {
      write: (data: string) => {
        output += data;
        return true;
      },
    };
    await run(
      app,
      [
        "resolve",
        "--json",
        "--ignore-file",
        ignoreA,
        "--ignore-file",
        ignoreB,
        dir,
      ],
      {
        process: { stdout: writer, stderr: writer },
        stdout: writer,
        stderr: writer,
        cwd: dir,
        env: {},
      } as never,
    );

    const result = JSON.parse(output) as { files: { path: string }[] };
    expect(result.files.map((f) => f.path)).toEqual(["keep.js"]);
  });
});
