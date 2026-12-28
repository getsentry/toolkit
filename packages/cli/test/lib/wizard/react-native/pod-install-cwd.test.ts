/**
 * podInstall runs `pod` in the iOS directory without a shell, so shell syntax
 * in the directory name (spaces, `&`, `;`, `$()`) never runs as a command.
 * A fake `pod` on PATH records the argv and working directory it got.
 */

import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { podInstall } from "../../../../src/lib/wizard/react-native/cocoapod.js";
import { TEST_TMP_DIR } from "../../../constants.js";

vi.mock("@clack/prompts", () => ({
  log: { error: vi.fn() },
  spinner: vi.fn(() => ({ start: vi.fn(), stop: vi.fn() })),
}));

vi.mock("../../../../src/lib/error-reporting.js", () => ({
  reportCliError: vi.fn(),
}));

/** Appends `{ argv, cwd }` as one JSON line to `$POD_CALLS_FILE`. */
const FAKE_POD = `#!/usr/bin/env node
require("node:fs").appendFileSync(
  process.env.POD_CALLS_FILE,
  JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }) + "\\n",
);
`;

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(join(TEST_TMP_DIR, "pod-install-cwd-"));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(tmpDir, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")("podInstall", () => {
  test("runs pod in a directory whose name has shell syntax", async () => {
    const pod = join(tmpDir, "pod");
    const callsFile = join(tmpDir, "pod-calls.jsonl");
    const iosDir = join(tmpDir, "ios dir & $(echo injected); x");
    await writeFile(pod, FAKE_POD);
    await chmod(pod, 0o755);
    await mkdir(iosDir);
    vi.stubEnv("PATH", `${tmpDir}${delimiter}${process.env["PATH"] ?? ""}`);
    vi.stubEnv("POD_CALLS_FILE", callsFile);

    await podInstall(iosDir);

    const calls = (await readFile(callsFile, "utf8").catch(() => ""))
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as unknown);
    const cwd = await realpath(iosDir);
    expect(calls).toEqual([
      { argv: ["repo", "update"], cwd },
      { argv: ["install", "--silent"], cwd },
    ]);
  });
});
