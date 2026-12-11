/**
 * `.sentryclirc` absence detection must not depend on `instanceof Error`:
 * a host running the CLI as a library in another JS realm (vm contexts,
 * test runners) hands back fs errors that fail that check (CLI-60J).
 */

import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, test, vi } from "vitest";

const statMock = vi.hoisted(() => vi.fn());

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, stat: statMock };
});

const { tryReadSentryCliRc } = await import("../../src/lib/sentryclirc.js");

/** An fs-like error created in another realm, so `instanceof Error` fails. */
function crossRealmError(code: string): unknown {
  const error = runInNewContext(
    `Object.assign(new Error("${code}: simulated, stat '/x/.sentryclirc'"), { code: "${code}" })`,
  ) as unknown;
  expect(error instanceof Error).toBe(false);
  return error;
}

describe("tryReadSentryCliRc with cross-realm errors", () => {
  afterEach(() => {
    statMock.mockReset();
  });

  test.each(["ENOENT", "EACCES"])(
    "treats a cross-realm %s as absent",
    async (code) => {
      statMock.mockRejectedValue(crossRealmError(code));
      await expect(tryReadSentryCliRc("/x/.sentryclirc")).resolves.toBeNull();
    },
  );

  test("still re-throws other cross-realm I/O errors", async () => {
    const error = crossRealmError("EIO");
    statMock.mockRejectedValue(error);
    await expect(tryReadSentryCliRc("/x/.sentryclirc")).rejects.toBe(error);
  });
});
