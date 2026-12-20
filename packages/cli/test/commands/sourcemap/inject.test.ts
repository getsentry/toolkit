/**
 * Tests for `sentry sourcemap inject` as a purely local command: it must
 * run without any stored or env-provided credentials, since it never calls
 * the Sentry API. Regression test for the `auth: false` opt-out.
 */

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildApplication, run } from "@stricli/core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { injectCommand } from "../../../src/commands/sourcemap/inject.js";
import { buildRouteMap } from "../../../src/lib/route-map.js";
import { useEnvSandbox, useTestConfigDir } from "../../helpers.js";
import type { Writer } from "../../../src/types/index.js";

type InjectFuncArgs = {
  ext?: string[];
  json?: boolean;
  "dry-run"?: boolean;
  "allow-empty"?: boolean;
};
type CmdFunc = (
  this: unknown,
  flags: InjectFuncArgs,
  dir: string,
) => Promise<unknown>;

function makeContext() {
  return {
    stdout: { write: vi.fn<Writer["write"]>(() => true) },
    stderr: { write: vi.fn<Writer["write"]>(() => true) },
    cwd: "/tmp",
  };
}

describe("sourcemap inject command — runs without authentication", () => {
  // Fresh config dir → no stored OAuth token; env sandbox → no env token.
  // preload.ts sets a fake SENTRY_AUTH_TOKEN so the auth guard passes for
  // most tests; this suite deliberately removes it.
  useTestConfigDir("sentry-inject-noauth-");
  useEnvSandbox([
    "SENTRY_AUTH_TOKEN",
    "SENTRY_TOKEN",
    "SENTRY_FORCE_ENV_TOKEN",
  ]);

  let dir: string;
  let func: CmdFunc;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "sentry-inject-noauth-"));
    func = (await injectCommand.loader()) as unknown as CmdFunc;
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("injects debug IDs with no stored credentials and no env token", async () => {
    await writeFile(
      join(dir, "app.js"),
      "console.log(1);\n//# sourceMappingURL=app.js.map\n",
    );
    await writeFile(
      join(dir, "app.js.map"),
      '{"version":3,"file":"app.js","sources":["app.ts"],"names":[],"mappings":"AAAA"}\n',
    );
    const ctx = makeContext();

    await expect(func.call(ctx, {}, dir)).resolves.toBeUndefined();

    const js = await readFile(join(dir, "app.js"), "utf8");
    expect(js).toMatch(/^\/\/# debugId=[0-9a-f-]{36}$/m);
    const map = JSON.parse(await readFile(join(dir, "app.js.map"), "utf8"));
    expect(map.debugId).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("sourcemap inject --ignore-file", () => {
  useTestConfigDir("sentry-inject-ignore-file-");

  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "sentry-inject-ignore-file-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("applies the patterns of every --ignore-file", async () => {
    await Promise.all(
      ["keep", "a", "b"].flatMap((name) => [
        writeFile(
          join(dir, `${name}.js`),
          `console.log(1);\n//# sourceMappingURL=${name}.js.map\n`,
        ),
        writeFile(
          join(dir, `${name}.js.map`),
          `{"version":3,"file":"${name}.js","sources":["${name}.ts"],"names":[],"mappings":"AAAA"}\n`,
        ),
      ]),
    );
    const ignoreA = join(dir, "a.ignore");
    const ignoreB = join(dir, "b.ignore");
    await writeFile(ignoreA, "a.js\n");
    await writeFile(ignoreB, "b.js\n");

    const app = buildApplication(
      buildRouteMap({
        routes: { inject: injectCommand },
        docs: { brief: "Test app" },
      }),
      { name: "test", scanner: { caseStyle: "allow-kebab-for-camel" } },
    );
    const writer = { write: () => true };
    await run(
      app,
      ["inject", "--ignore-file", ignoreA, "--ignore-file", ignoreB, dir],
      {
        process: { stdout: writer, stderr: writer },
        stdout: writer,
        stderr: writer,
        cwd: dir,
        env: {},
      } as never,
    );

    const debugIdLine = /^\/\/# debugId=/m;
    expect(await readFile(join(dir, "keep.js"), "utf8")).toMatch(debugIdLine);
    expect(await readFile(join(dir, "a.js"), "utf8")).not.toMatch(debugIdLine);
    expect(await readFile(join(dir, "b.js"), "utf8")).not.toMatch(debugIdLine);
  });
});

describe("sourcemap inject — Hermes bytecode without a debug ID", () => {
  useTestConfigDir("sentry-inject-hermes-");

  let dir: string;
  let bundle: string;
  let func: CmdFunc;
  // The Hermes magic bytes, then the bytecode version.
  const bytecode = Buffer.from("c61fbc03c103191f60000000", "hex");
  const map = '{"version":3,"sources":["a.js"],"names":[],"mappings":"AAAA"}';

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "sentry-inject-hermes-"));
    bundle = join(dir, "index.android.bundle");
    await writeFile(bundle, bytecode);
    await writeFile(`${bundle}.map`, map);
    func = (await injectCommand.loader()) as unknown as CmdFunc;
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test.each([
    { name: "inject", dryRun: false },
    { name: "inject --dry-run", dryRun: true },
  ])("$name reports the bundle as skipped", async ({ dryRun }) => {
    const ctx = makeContext();
    await func.call(ctx, { ext: ["bundle"], "dry-run": dryRun }, dir);

    const out = ctx.stdout.write.mock.calls.join("");
    expect(out).toMatch(/Files modified\W+0/);
    expect(out).toMatch(/Files skipped\W+1/);
    expect(out).toContain(
      `${bundle} → skipped: Hermes bytecode without a debug ID`,
    );
    expect(ctx.stderr.write.mock.calls.join("")).toContain(
      "The CLI can't add a debug ID to Hermes bytecode. Configure the " +
        "Sentry React Native Metro plugin to add one before Hermes compiles " +
        "the bundle.",
    );
    expect(await readFile(bundle)).toEqual(bytecode);
    expect(await readFile(`${bundle}.map`, "utf8")).toBe(map);
  });

  test("--json gives the skip reason", async () => {
    const ctx = makeContext();
    await func.call(ctx, { ext: ["bundle"], json: true }, dir);

    expect(JSON.parse(ctx.stdout.write.mock.calls.join(""))).toMatchObject({
      modified: 0,
      skipped: 1,
      files: [
        {
          jsPath: bundle,
          injected: false,
          debugId: "",
          skipReason: "hermes_bytecode",
        },
      ],
    });
  });
});

describe("sourcemap inject --json", () => {
  let dir: string;
  let func: CmdFunc;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "sentry-inject-json-"));
    func = (await injectCommand.loader()) as unknown as CmdFunc;
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("reports only the declared fields of an inline map", async () => {
    const map = Buffer.from(
      JSON.stringify({ version: 3, sources: ["a.ts"], mappings: "" }),
    ).toString("base64");
    const jsPath = join(dir, "app.js");
    await writeFile(
      jsPath,
      `console.log(1);\n//# sourceMappingURL=data:application/json;base64,${map}\n`,
    );
    const ctx = makeContext();
    await func.call(ctx, { json: true }, dir);

    const output = JSON.parse(ctx.stdout.write.mock.calls.join(""));
    expect(output.modified).toBe(1);
    expect(output.files).toHaveLength(1);
    expect(Object.keys(output.files[0]).sort()).toEqual([
      "debugId",
      "injected",
      "jsPath",
    ]);
    expect(output.files[0]).toMatchObject({ jsPath, injected: true });
  });
});
