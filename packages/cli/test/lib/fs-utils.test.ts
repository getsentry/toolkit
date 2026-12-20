/**
 * Tests for DSN file system utilities.
 *
 * Verifies that handleFileError correctly distinguishes expected filesystem
 * errors (ignored, debug-logged) from unexpected ones (reported to Sentry).
 */

import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { canBypassFilePermissions } from "../helpers.js";

const { reportCliError } = vi.hoisted(() => ({
  reportCliError: vi.fn(),
}));

vi.mock("../../src/lib/error-reporting.js", () => ({ reportCliError }));
vi.mock("@sentry/node", () => ({
  startSpan: (_opts: unknown, fn: () => unknown) => fn(),
}));

const { findFile, handleFileError } = await import("../../src/lib/fs-utils.js");

/** Create an Error with a `code` property, mimicking Node/Bun errno errors. */
function errnoError(code: string, message?: string): Error {
  const err = new Error(message ?? code) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

describe("handleFileError", () => {
  beforeEach(() => {
    reportCliError.mockClear();
  });

  afterEach(() => {
    reportCliError.mockClear();
  });

  describe("ignorable errors (should NOT report to Sentry)", () => {
    test("ENOENT — file does not exist", () => {
      handleFileError(errnoError("ENOENT"), {
        operation: "test",
        path: "/missing",
      });
      expect(reportCliError).not.toHaveBeenCalled();
    });

    test("EACCES — permission denied", () => {
      handleFileError(errnoError("EACCES"), {
        operation: "test",
        path: "/secret",
      });
      expect(reportCliError).not.toHaveBeenCalled();
    });

    test("EPERM — operation not permitted", () => {
      handleFileError(errnoError("EPERM"), {
        operation: "test",
        path: "/locked",
      });
      expect(reportCliError).not.toHaveBeenCalled();
    });

    test("EISDIR — path is a directory, not a file", () => {
      handleFileError(
        errnoError("EISDIR", "Directories cannot be read like files"),
        {
          operation: "checkEnvForDsn",
          path: "/project/.env",
        },
      );
      expect(reportCliError).not.toHaveBeenCalled();
    });

    test("ENOTDIR — path component is not a directory", () => {
      handleFileError(errnoError("ENOTDIR"), {
        operation: "test",
        path: "/file.txt/child",
      });
      expect(reportCliError).not.toHaveBeenCalled();
    });

    test("ETIMEDOUT — connection timed out on a network mount", () => {
      handleFileError(errnoError("ETIMEDOUT"), {
        operation: "scandir",
        path: "/mnt/cloud-storage",
      });
      expect(reportCliError).not.toHaveBeenCalled();
    });

    test("ENOTCONN — scandir on a disconnected network or FUSE mount", () => {
      handleFileError(
        errnoError("ENOTCONN", "ENOTCONN: socket is not connected, scandir"),
        {
          operation: "scan.walk.readdir",
          path: "/mnt/remote",
        },
      );
      expect(reportCliError).not.toHaveBeenCalled();
    });

    test("UNKNOWN code — non-POSIX error with UNKNOWN code", () => {
      handleFileError(errnoError("UNKNOWN", "Unknown system error -11"), {
        operation: "scandir",
        path: "/Users/austin/Documents/app-audit.trace",
      });
      expect(reportCliError).not.toHaveBeenCalled();
    });

    test("Unknown system error — macOS non-POSIX errno with no standard code", () => {
      const err = new Error(
        "Unknown system error -11: Unknown system error -11, scandir '/Users/austin/Documents/app-audit.trace'",
      ) as NodeJS.ErrnoException;
      // No code property — Node.js couldn't map errno to a POSIX name
      handleFileError(err, {
        operation: "scandir",
        path: "/Users/austin/Documents/app-audit.trace",
      });
      expect(reportCliError).not.toHaveBeenCalled();
    });
  });

  describe("unhealthy mounts and virtual filesystems (should NOT report)", () => {
    // Real readdir failures seen in CLI-1ES: /proc (EINVAL), OneDrive FUSE
    // (EIO), stale AppImage / FreeRDP mounts under /tmp (ENOTCONN), macOS
    // .trace bundles (ECANCELED), Bun on cloud-storage dirs (EINTR).
    test.each([
      "EINVAL",
      "EIO",
      "ECANCELED",
      "EINTR",
      "EAGAIN",
      "EBUSY",
      "ESTALE",
      "EHOSTDOWN",
      "ELOOP",
    ])("%s from scandir", (code) => {
      const err = errnoError(code, `${code}: failed, scandir '/mnt/x'`);
      (err as NodeJS.ErrnoException).syscall = "scandir";
      handleFileError(err, { operation: "scan.walk.readdir", path: "/mnt/x" });
      expect(reportCliError).not.toHaveBeenCalled();
    });
  });

  describe("unexpected errors (SHOULD report to Sentry)", () => {
    test.each(["EMFILE", "ENFILE", "EBADF"])(
      "%s — descriptor misuse/exhaustion caused by the CLI",
      (code) => {
        handleFileError(errnoError(code), { operation: "scan.walk.readdir" });
        expect(reportCliError).toHaveBeenCalledTimes(1);
      },
    );

    test("Node ERR_* codes — API misuse in our own code", () => {
      handleFileError(errnoError("ERR_INVALID_ARG_TYPE"), {
        operation: "test",
      });
      expect(reportCliError).toHaveBeenCalledTimes(1);
    });

    test("ENOMEM — out of memory", () => {
      handleFileError(errnoError("ENOMEM"), { operation: "test" });
      expect(reportCliError).toHaveBeenCalledTimes(1);
    });

    test("generic Error without code", () => {
      handleFileError(new Error("something broke"), { operation: "test" });
      expect(reportCliError).toHaveBeenCalledTimes(1);
    });

    test("non-Error value", () => {
      handleFileError("string error", { operation: "test" });
      expect(reportCliError).toHaveBeenCalledTimes(1);
    });
  });

  test("passes context tags and extras to Sentry", () => {
    const error = new Error("unexpected");
    handleFileError(error, {
      operation: "checkEnvForDsn",
      path: "/project/.env",
    });
    expect(reportCliError).toHaveBeenCalledWith(error, {
      tags: { operation: "checkEnvForDsn" },
      extra: { path: "/project/.env" },
    });
  });
});

describe("findFile", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "find-file-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("returns the first extension that exists, in order", async () => {
    await writeFile(join(dir, "next.config.mjs"), "");
    await writeFile(join(dir, "next.config.cjs"), "");

    expect(await findFile(join(dir, "next.config"))).toBe(
      join(dir, "next.config.mjs"),
    );
  });

  test("skips a directory with a matching name", async () => {
    await mkdir(join(dir, "next.config.js"));
    await writeFile(join(dir, "next.config.ts"), "");

    expect(await findFile(join(dir, "next.config"))).toBe(
      join(dir, "next.config.ts"),
    );
  });

  test("returns undefined when no extension matches", async () => {
    expect(
      await findFile(join(dir, "vite.config"), [".js", ".ts"]),
    ).toBeUndefined();
  });
});

describe("replaceFileContents", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "replace-file-"));
  });

  afterEach(async () => {
    await chmod(dir, 0o755);
    await rm(dir, { recursive: true, force: true });
  });

  test("replaces the contents and keeps the file's permissions", async () => {
    const { replaceFileContents } = await import("../../src/lib/fs-utils.js");
    const path = join(dir, "app.wasm");
    await writeFile(path, "old");
    await chmod(path, 0o755);

    await replaceFileContents(path, Buffer.from("new"));

    expect(await readFile(path, "utf-8")).toBe("new");
    expect((await stat(path)).mode.toString(8).slice(-3)).toBe("755");
    expect(await readdir(dir)).toEqual(["app.wasm"]);
  });

  test("updates the file a symlink points to and keeps the link", async () => {
    const { replaceFileContents } = await import("../../src/lib/fs-utils.js");
    await mkdir(join(dir, "cache"));
    const real = join(dir, "cache", "app.wasm");
    const link = join(dir, "app.wasm");
    await writeFile(real, "old");
    await symlink(real, link);

    await replaceFileContents(link, Buffer.from("new"));

    expect(await readFile(real, "utf-8")).toBe("new");
    expect((await stat(link)).isFile()).toBe(true);
    expect(await readdir(dir)).toEqual(["app.wasm", "cache"]);
  });

  test.skipIf(canBypassFilePermissions())(
    "leaves the original untouched when the write fails",
    async () => {
      const { replaceFileContents } = await import("../../src/lib/fs-utils.js");
      const path = join(dir, "app.wasm");
      await writeFile(path, "old");
      // No new file can be created in a read-only directory.
      await chmod(dir, 0o555);

      await expect(
        replaceFileContents(path, Buffer.from("new")),
      ).rejects.toThrow();

      expect(await readFile(path, "utf-8")).toBe("old");
      expect(await readdir(dir)).toEqual(["app.wasm"]);
    },
  );
});
