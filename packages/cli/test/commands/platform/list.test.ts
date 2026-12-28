/**
 * Platform List Command Tests
 *
 * Tests for the `sentry platform list` command in
 * src/commands/platform/list.ts, which reads the release registry and falls
 * back to the bundled snapshot.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import { listCommand } from "../../../src/commands/platform/list.js";
import type { SentryContext } from "../../../src/context.js";
import { EXIT, OutputError } from "../../../src/lib/errors.js";
import { SNAPSHOT_PLATFORM_IDS } from "../../../src/lib/platform-snapshot.js";
import { loadCommand, useTestConfigDir } from "../../helpers.js";
import type { Writer } from "../../../src/types/index.js";

useTestConfigDir("platform-list-");

/** A `/platforms` response with one platform per kind of entry. */
const REGISTRY_PLATFORMS = {
  "javascript-nextjs": {
    sdk: "sentry.javascript.nextjs",
    latest: {
      canonical: "npm:@sentry/nextjs",
      version: "11.0.0",
      repo_url: "https://github.com/getsentry/sentry-javascript",
      main_docs_url:
        "https://docs.sentry.io/platforms/javascript/guides/nextjs/",
    },
  },
  "python-new-framework": {
    sdk: "sentry.python",
    latest: { canonical: "pypi:sentry-sdk", version: "3.0.0" },
  },
  minidump: { sdk: null, latest: null },
};

function createMockContext(): {
  context: SentryContext;
  stdoutWrite: ReturnType<typeof vi.fn>;
} {
  const stdoutWrite = vi.fn<Writer["write"]>(() => true);
  return {
    context: {
      process,
      env: process.env,
      stdout: { write: stdoutWrite },
      stderr: { write: vi.fn<Writer["write"]>(() => true) },
      stdin: process.stdin,
      cwd: "/tmp",
      homeDir: "/tmp",
      configDir: "/tmp",
    },
    stdoutWrite,
  };
}

async function runList(flags: { json: boolean; search?: string }) {
  const { context, stdoutWrite } = createMockContext();
  const func = await loadCommand(listCommand);
  await func.call(context, flags);
  return stdoutWrite.mock.calls.map((c) => c[0]).join("");
}

function stubRegistry() {
  const fetchMock = vi
    .fn()
    .mockResolvedValue(Response.json(REGISTRY_PLATFORMS));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("platform list", () => {
  test("lists the registry's platforms with their SDK, package and wizard", async () => {
    const fetchMock = stubRegistry();

    const output = await runList({ json: false });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://release-registry.services.sentry.io/platforms",
      expect.anything(),
    );
    expect(output).toContain("python-new-framework");
    expect(output).toContain("sentry.python");
    expect(output).toContain("npm:@sentry/nextjs");
    expect(output).toContain("4 platforms");
  });

  test("--json outputs one object per platform, with other", async () => {
    stubRegistry();

    const parsed = JSON.parse(await runList({ json: true }));

    expect(parsed).toEqual([
      expect.objectContaining({
        platform: "javascript-nextjs",
        sdk: "sentry.javascript.nextjs",
        package: "npm:@sentry/nextjs",
        version: "11.0.0",
        wizard: "nextjs",
      }),
      expect.objectContaining({
        platform: "minidump",
        sdk: null,
        wizard: null,
      }),
      expect.objectContaining({ platform: "other", sdk: null }),
      expect.objectContaining({
        platform: "python-new-framework",
        repoUrl: null,
        docsUrl: null,
      }),
    ]);
  });

  test("reads a repeat run from the cache", async () => {
    const fetchMock = stubRegistry();

    await runList({ json: true });
    await runList({ json: true });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("falls back to the bundled snapshot when the registry can't be reached", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("fetch failed")),
    );

    const parsed: { platform: string }[] = JSON.parse(
      await runList({ json: true }),
    );

    expect(parsed.map((p) => p.platform)).toEqual(SNAPSHOT_PLATFORM_IDS);
  });

  test("--search filters to matching platforms only", async () => {
    stubRegistry();

    const parsed: { platform: string }[] = JSON.parse(
      await runList({ json: true, search: "python" }),
    );

    expect(parsed.map((p) => p.platform)).toEqual(["python-new-framework"]);
  });

  test("--search with no matches exits non-zero with empty results, not a broken table", async () => {
    stubRegistry();
    const { context } = createMockContext();
    const func = await loadCommand(listCommand);

    const err = await func
      .call(context, { json: false, search: "nonexistent-xyz-platform" })
      .catch((e: Error) => e);

    expect(err).toBeInstanceOf(OutputError);
    expect((err as OutputError).exitCode).toBe(EXIT.OUTPUT_ERROR);
    expect((err as OutputError).data).toEqual([]);
  });
});
