/**
 * Tests for `sentry build download`.
 *
 * Drives the command through its wrapper `loader()` and spies on the
 * preprod-artifacts API + org/region resolution, so the orchestration
 * (URL rewrite, format inference, default output path, not-installable guard)
 * is exercised without a network.
 */

import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { downloadCommand } from "../../../src/commands/build/download.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as preprod from "../../../src/lib/api/preprod-artifacts.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as region from "../../../src/lib/region.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as resolveTarget from "../../../src/lib/resolve-target.js";
import { loadCommand } from "../../helpers.js";

let tmpDir: string;

/** Minimal SentryContext with stdout capture and cwd pinned to the temp dir. */
function createContext() {
  const writes: string[] = [];
  return {
    context: {
      stdout: {
        write: (data: string | Uint8Array) => {
          writes.push(
            typeof data === "string" ? data : new TextDecoder().decode(data),
          );
          return true;
        },
      },
      stderr: { write: () => true },
      cwd: tmpDir,
    },
    output: () => writes.join(""),
  };
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

describe("build download", () => {
  let installSpy: ReturnType<typeof vi.spyOn>;
  let downloadSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), "build-download-"));
    vi.spyOn(resolveTarget, "resolveOrg").mockResolvedValue({
      org: "test-org",
    });
    vi.spyOn(region, "resolveOrgRegion").mockResolvedValue(
      "https://us.sentry.io",
    );
    installSpy = vi.spyOn(preprod, "getBuildInstallDetails");
    downloadSpy = vi
      .spyOn(preprod, "downloadBuildArtifact")
      .mockImplementation(async () => ({
        body: Readable.from([Buffer.from("FAKE-BINARY")]),
        fileName: undefined,
      }));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(tmpDir, { recursive: true, force: true });
  });

  test("downloads an ipa to the default path (rewriting plist → ipa)", async () => {
    installSpy.mockResolvedValue({
      isInstallable: true,
      installUrl: "https://us.sentry.io/dl/?response_format=plist",
    });
    const { context, output } = createContext();
    const func = await loadCommand(downloadCommand);

    await func.call(context, { output: undefined }, "build-1");

    expect(installSpy).toHaveBeenCalledWith("test-org", "build-1");
    // The plist manifest URL is rewritten to fetch the ipa binary.
    expect(downloadSpy.mock.calls.at(-1)?.[1]).toContain("response_format=ipa");
    const dest = join(tmpDir, "preprod_artifact_build-1.ipa");
    expect(await exists(dest)).toBe(true);
    expect(await readFile(dest, "utf8")).toBe("FAKE-BINARY");
    expect(output()).toContain("build-1");
    expect(output()).toContain("ipa");
  });

  test("names the file after the artifact when Sentry names it", async () => {
    installSpy.mockResolvedValue({
      isInstallable: true,
      installUrl: "https://us.sentry.io/dl/?response_format=ipa",
    });
    downloadSpy.mockResolvedValue({
      body: Readable.from([Buffer.from("FAKE-BINARY")]),
      fileName: "com.example.app-Release@1.2.0+42.ipa",
    });
    const func = await loadCommand(downloadCommand);

    await func.call(createContext().context, {}, "b1");

    expect(
      await readFile(
        join(tmpDir, "com.example.app-Release@1.2.0+42.ipa"),
        "utf8",
      ),
    ).toBe("FAKE-BINARY");
  });

  test("writes the bytes to stdout with --output -", async () => {
    installSpy.mockResolvedValue({
      isInstallable: true,
      installUrl: "https://us.sentry.io/dl/?response_format=ipa",
    });
    const { context, output } = createContext();
    const func = await loadCommand(downloadCommand);

    await func.call(context, { output: "-" }, "b1");

    expect(output()).toBe("FAKE-BINARY");
    expect(await exists(join(tmpDir, "preprod_artifact_b1.ipa"))).toBe(false);
  });

  test("writes to a custom --output path", async () => {
    installSpy.mockResolvedValue({
      isInstallable: true,
      installUrl: "https://us.sentry.io/dl/?response_format=apk",
    });
    const outPath = join(tmpDir, "custom.apk");
    const { context } = createContext();
    const func = await loadCommand(downloadCommand);

    await func.call(context, { output: outPath }, "b2");

    expect(await exists(outPath)).toBe(true);
    expect(await exists(join(tmpDir, "preprod_artifact_b2.apk"))).toBe(false);
  });

  test("rejects a non-installable build without downloading", async () => {
    installSpy.mockResolvedValue({ isInstallable: false, installUrl: null });
    const { context } = createContext();
    const func = await loadCommand(downloadCommand);

    await expect(
      func.call(context, { output: undefined }, "b3"),
    ).rejects.toThrow(/not installable/i);
    expect(downloadSpy).not.toHaveBeenCalled();
  });
});
