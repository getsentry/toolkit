import { describe, expect, it } from "vitest";
import {
  type ExecuteError,
  execute,
} from "../../../../src/lib/wizard/utils/bash.js";

const node = `"${process.execPath}"`;

describe("execute", () => {
  it("resolves with stdout", async () => {
    await expect(
      execute(`${node} -e "process.stdout.write('out')"`),
    ).resolves.toBe("out");
  });

  it("rejects with the command's stdout and stderr", async () => {
    const error = (await execute(
      `${node} -e "process.stdout.write('out');process.stderr.write('err');process.exit(1)"`,
    ).catch((thrown: unknown) => thrown)) as ExecuteError;

    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe(1);
    expect(error.stdout).toBe("out");
    expect(error.stderr).toBe("err");
  });
});
