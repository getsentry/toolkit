/**
 * A failed install reports the package manager's error code and exit code to
 * Sentry, so install failures can be told apart without the install output,
 * which stays in the local log file.
 */

import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { reportCliError } from "../../../../../src/lib/error-reporting.js";
import { installPackage } from "../../../../../src/lib/wizard/utils/clack/index.js";
import {
  NPM,
  PNPM,
  type PackageManager,
} from "../../../../../src/lib/wizard/utils/package-manager.js";
import { TEST_TMP_DIR } from "../../../../constants.js";

vi.mock("@clack/prompts", () => ({
  isCancel: () => false,
  log: { info: vi.fn(), error: vi.fn() },
  outro: vi.fn(),
  spinner: vi.fn(() => ({ start: vi.fn(), stop: vi.fn() })),
}));

vi.mock("../../../../../src/lib/error-reporting.js", () => ({
  reportCliError: vi.fn(),
}));

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(join(TEST_TMP_DIR, "install-package-error-report-"));
  vi.spyOn(process, "cwd").mockReturnValue(tmpDir);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.mocked(reportCliError).mockClear();
  await rm(tmpDir, { recursive: true, force: true });
});

/** Put a fake `name` on PATH that prints `output` to stderr and exits 1. */
async function fakeFailingPackageManager(
  name: string,
  output: string,
): Promise<void> {
  const bin = join(tmpDir, name);
  await writeFile(
    bin,
    `#!/usr/bin/env node\nprocess.stderr.write(${JSON.stringify(output)});\nprocess.exit(1);\n`,
  );
  await chmod(bin, 0o755);
  vi.stubEnv("PATH", `${tmpDir}${delimiter}${process.env["PATH"] ?? ""}`);
}

/** Run a failing install and return the tags it reported. */
async function reportedTags(
  packageManager: PackageManager,
): Promise<Record<string, string> | undefined> {
  await expect(
    installPackage({
      alreadyInstalled: false,
      packageName: "@sentry/react-native",
      askBeforeUpdating: false,
      packageManager,
    }),
  ).rejects.toThrow();
  expect(reportCliError).toHaveBeenCalledTimes(1);
  return vi.mocked(reportCliError).mock.calls[0]?.[1]?.tags;
}

describe.skipIf(process.platform === "win32")(
  "installPackage failure report",
  () => {
    test("tags npm's error code and the exit code", async () => {
      await fakeFailingPackageManager(
        "npm",
        "npm error code ERESOLVE\nnpm error ERESOLVE unable to resolve dependency tree\n",
      );

      expect(await reportedTags(NPM)).toMatchObject({
        "error-type": "process_error",
        "exit-code": "1",
        "install-error-code": "ERESOLVE",
      });
    });

    test("tags npm's error code in the npm 9 format", async () => {
      await fakeFailingPackageManager(
        "npm",
        "npm ERR! code E404\nnpm ERR! 404 Not Found\n",
      );

      expect(await reportedTags(NPM)).toMatchObject({
        "install-error-code": "E404",
      });
    });

    test.each([
      ["npm error code EAI_AGAIN\n", "EAI_AGAIN"],
      [
        "npm ERR! code SELF_SIGNED_CERT_IN_CHAIN\n",
        "SELF_SIGNED_CERT_IN_CHAIN",
      ],
      ["npm error code ERR_SOCKET_TIMEOUT\n", "ERR_SOCKET_TIMEOUT"],
      [
        "\u001b[31mnpm error\u001b[39m code \u001b[1mEAI_AGAIN\u001b[22m\n",
        "EAI_AGAIN",
      ],
    ])("tags the whole npm code from %j", async (output, code) => {
      await fakeFailingPackageManager("npm", output);

      expect(await reportedTags(NPM)).toMatchObject({
        "install-error-code": code,
      });
    });

    test("tags the signal when the install is killed", async () => {
      const bin = join(tmpDir, "npm");
      await writeFile(
        bin,
        `#!/usr/bin/env node\nprocess.kill(process.pid, "SIGTERM");\n`,
      );
      await chmod(bin, 0o755);
      vi.stubEnv("PATH", `${tmpDir}${delimiter}${process.env["PATH"] ?? ""}`);

      expect(await reportedTags(NPM)).toMatchObject({
        "exit-code": "none",
        signal: "SIGTERM",
      });
    });

    test("tags pnpm's error code", async () => {
      await fakeFailingPackageManager(
        "pnpm",
        " ERR_PNPM_PEER_DEP_ISSUES  Unmet peer dependencies\n",
      );

      expect(await reportedTags(PNPM)).toMatchObject({
        "install-error-code": "ERR_PNPM_PEER_DEP_ISSUES",
      });
    });

    test("reports a package manager that fails to start once, with ENOENT", async () => {
      vi.stubEnv("PATH", tmpDir);

      expect(await reportedTags(NPM)).toMatchObject({
        "error-type": "spawn_error",
        "exit-code": "none",
        "install-error-code": "ENOENT",
      });
      // Node emits `close` after the spawn `error`; it must not report again.
      await setTimeout(100);
      expect(reportCliError).toHaveBeenCalledTimes(1);
    });

    test("tags unknown when the output has no error code", async () => {
      await fakeFailingPackageManager("npm", "something went wrong\n");

      expect(await reportedTags(NPM)).toMatchObject({
        "exit-code": "1",
        "install-error-code": "unknown",
      });
    });
  },
);
