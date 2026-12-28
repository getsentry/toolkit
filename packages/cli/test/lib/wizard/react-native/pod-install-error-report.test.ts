/**
 * A failed `pod install` reports which pod command failed and its exit code,
 * or the `ENOENT` error code when `pod` is not on PATH. pod's output stays on
 * the terminal.
 */

import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { reportCliError } from "../../../../src/lib/error-reporting.js";
import { podInstall } from "../../../../src/lib/wizard/react-native/cocoapod.js";
import { TEST_TMP_DIR } from "../../../constants.js";

vi.mock("@clack/prompts", () => ({
  log: { error: vi.fn() },
  spinner: vi.fn(() => ({ start: vi.fn(), stop: vi.fn() })),
}));

vi.mock("../../../../src/lib/error-reporting.js", () => ({
  reportCliError: vi.fn(),
}));

/** Succeeds for `pod repo update`, exits 1 for `pod install`. */
const FAILING_INSTALL_POD = `#!/usr/bin/env node
process.exit(process.argv[2] === "install" ? 1 : 0);
`;

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(join(TEST_TMP_DIR, "pod-install-error-report-"));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.mocked(reportCliError).mockClear();
  await rm(tmpDir, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")(
  "podInstall failure report",
  () => {
    test("tags the pod command that failed and its exit code", async () => {
      const pod = join(tmpDir, "pod");
      await writeFile(pod, FAILING_INSTALL_POD);
      await chmod(pod, 0o755);
      vi.stubEnv("PATH", `${tmpDir}:${process.env["PATH"] ?? ""}`);

      await podInstall(tmpDir);

      expect(reportCliError).toHaveBeenCalledWith(expect.any(Error), {
        tags: {
          "pod-command": "pod install --silent",
          "exit-code": "1",
          "error-code": "none",
          signal: "none",
        },
      });
    });

    test("tags ENOENT when pod is not on PATH", async () => {
      vi.stubEnv("PATH", tmpDir);

      await podInstall(tmpDir);

      expect(reportCliError).toHaveBeenCalledWith(expect.any(Error), {
        tags: {
          "pod-command": "pod repo update",
          "exit-code": "none",
          "error-code": "ENOENT",
          signal: "none",
        },
      });
    });
  },
);
