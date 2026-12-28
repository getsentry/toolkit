import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { TEST_RUN_DIR_PREFIX, TEST_TMP_DIR } from "../constants.js";
import { setup } from "../global-setup.js";

test("a new test run removes only the directories of runs that ended", () => {
  const { pid } = spawnSync(process.execPath, ["--version"]);
  const ended = join(tmpdir(), `${TEST_RUN_DIR_PREFIX}${pid}`);
  const running = join(tmpdir(), `${TEST_RUN_DIR_PREFIX}${process.pid}`);
  mkdirSync(join(ended, "w1"), { recursive: true });
  mkdirSync(join(running, "w1"), { recursive: true });

  try {
    setup();

    expect(existsSync(ended)).toBe(false);
    expect(existsSync(running)).toBe(true);
    expect(existsSync(TEST_TMP_DIR)).toBe(true);
  } finally {
    rmSync(running, { recursive: true, force: true });
  }
});
