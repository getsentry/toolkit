/**
 * Tests for `sentry snapshots download`.
 *
 * Drives the command via its wrapper `loader()`. Org resolution and the
 * snapshot API are spied; extraction runs for real against an in-memory ZIP
 * built with fflate, writing into a temp output directory.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { downloadCommand } from "../../../src/commands/snapshots/download.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as preprod from "../../../src/lib/api/preprod-artifacts.js";
import { ContextError, ValidationError } from "../../../src/lib/errors.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as resolveTarget from "../../../src/lib/resolve-target.js";
import { loadCommand } from "../../helpers.js";

let tmpDir: string;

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
      env: {} as NodeJS.ProcessEnv,
      process: { ...process, exitCode: undefined } as typeof process,
    },
    output: () => writes.join(""),
  };
}

function snapshotZip(): Buffer {
  return Buffer.from(
    zipSync({ "img1.png": strToU8("A"), "img2.png": strToU8("B") }),
  );
}

/** Yield a buffer as a chunked async stream (a fresh generator per call). */
async function* streamOf(buffer: Uint8Array): AsyncIterable<Uint8Array> {
  const chunkSize = 8;
  for (let offset = 0; offset < buffer.length; offset += chunkSize) {
    yield buffer.subarray(offset, offset + chunkSize);
  }
}

describe("snapshots download", () => {
  let downloadSpy: ReturnType<typeof vi.spyOn>;
  let latestSpy: ReturnType<typeof vi.spyOn>;
  let waitSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), "snap-dl-"));
    vi.spyOn(resolveTarget, "resolveOrg").mockResolvedValue({
      org: "test-org",
    });
    waitSpy = vi
      .spyOn(preprod, "waitForSnapshotArchive")
      .mockResolvedValue(undefined);
    // Fresh streamable body per call (an async generator is single-use).
    downloadSpy = vi
      .spyOn(preprod, "openSnapshotArchive")
      .mockImplementation(() =>
        Promise.resolve({
          ok: true,
          status: 200,
          body: streamOf(snapshotZip()),
        } as unknown as Response),
      );
    latestSpy = vi.spyOn(preprod, "getLatestBaseSnapshot").mockResolvedValue({
      headArtifactId: "resolved-art",
      imageCount: 2,
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(tmpDir, { recursive: true, force: true });
  });

  test("downloads a snapshot by its numeric ID and extracts images", async () => {
    const out = join(tmpDir, "base");
    const harness = createContext();
    const func = await loadCommand(downloadCommand);

    await func.call(harness.context, { output: out }, "1234");

    expect(waitSpy).toHaveBeenCalledWith(
      "test-org",
      "1234",
      expect.any(Function),
    );
    expect(downloadSpy).toHaveBeenCalledWith("test-org", "1234");
    expect(latestSpy).not.toHaveBeenCalled();
    expect(harness.output()).toContain("1234");
    expect(harness.output()).toContain("2");
  });

  test("resolves the latest baseline of an app ID", async () => {
    const harness = createContext();
    const func = await loadCommand(downloadCommand);

    await func.call(
      harness.context,
      { branch: "main", output: join(tmpDir, "base") },
      "my-app",
    );

    expect(latestSpy).toHaveBeenCalledWith("test-org", "my-app", {
      branch: "main",
      project: undefined,
    });
    expect(downloadSpy).toHaveBeenCalledWith("test-org", "resolved-art");
  });

  test.each([
    [{ "snapshot-id": "snap-1" }, "snap-1", false],
    [{ "app-id": "123" }, "resolved-art", true],
  ])("still takes the hidden %o flag", async (flags, downloaded, latest) => {
    const func = await loadCommand(downloadCommand);
    await func.call(createContext().context, {
      ...flags,
      output: join(tmpDir, "base"),
    });

    expect(downloadSpy).toHaveBeenCalledWith("test-org", downloaded);
    expect(latestSpy).toHaveBeenCalledTimes(latest ? 1 : 0);
  });

  test("rejects a positional together with an ID flag", async () => {
    const func = await loadCommand(downloadCommand);
    await expect(
      func.call(createContext().context, { "app-id": "a" }, "1234"),
    ).rejects.toThrow(ValidationError);
  });

  test("rejects a missing snapshot or app ID", async () => {
    const func = await loadCommand(downloadCommand);
    await expect(
      func.call(createContext().context, { branch: "main" }),
    ).rejects.toThrow(ContextError);
  });

  test("rejects --branch with a snapshot ID", async () => {
    const func = await loadCommand(downloadCommand);
    await expect(
      func.call(createContext().context, { branch: "main" }, "1234"),
    ).rejects.toThrow(ValidationError);
  });
});
