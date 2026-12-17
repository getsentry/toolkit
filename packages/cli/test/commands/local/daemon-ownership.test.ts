import { mkdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { useTestConfigDir } from "../../helpers.js";
import {
  claimDaemonOwnership,
  getRunningLocalDaemon,
  LOCAL_DAEMON_STATE_FILENAME,
  waitForLocalDaemonShutdown,
  writeLocalDaemonState,
} from "../../../src/commands/local/daemon.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, readFile: vi.fn(fs.readFile), stat: vi.fn(fs.stat) };
});
const getConfigDir = useTestConfigDir("local-owner-race-");
afterEach(() => vi.restoreAllMocks());

describe("Local daemon ownership", () => {
  test.each(["read", "stat"])(
    "retries when ownership disappears during %s",
    async (stage) => {
      const directory = getConfigDir();
      await mkdir(directory, { recursive: true });
      const owner = join(directory, "local-control-plane.owner");
      await writeFile(owner, "");
      const disappear = async () => {
        await rm(owner);
        throw Object.assign(new Error("owner released"), { code: "ENOENT" });
      };
      if (stage === "read")
        vi.mocked(readFile).mockImplementationOnce(disappear);
      else vi.mocked(stat).mockImplementationOnce(disappear);
      const release = await claimDaemonOwnership(directory);
      expect(await readFile(owner, "utf8")).toBe(String(process.pid));
      await release();
    },
  );

  test("treats discovery that a shutting-down daemon removes during stale recovery as released", async () => {
    const directory = getConfigDir();
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, "local-control-plane.owner"),
      String(process.pid),
    );
    await writeLocalDaemonState(directory, {
      host: "127.0.0.1",
      port: 9,
      pid: process.pid,
      token: "stale",
      version: 1,
    });
    const refused = Object.assign(new TypeError("fetch failed"), {
      cause: Object.assign(new Error("connect ECONNREFUSED"), {
        code: "ECONNREFUSED",
      }),
    });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(refused));
    vi.mocked(stat).mockImplementationOnce(async () => {
      await rm(join(directory, LOCAL_DAEMON_STATE_FILENAME));
      throw Object.assign(new Error("discovery removed"), { code: "ENOENT" });
    });
    try {
      await expect(getRunningLocalDaemon()).resolves.toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("claims an invalid owner that expires on the last recovery inspection", async () => {
    const fs =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    const directory = getConfigDir();
    await mkdir(directory, { recursive: true });
    const owner = join(directory, "local-control-plane.owner");
    await writeFile(owner, "");
    const snapshot = await fs.stat(owner);
    let inspection = 0;
    // Hold the invalid file inside its grace period until the retry boundary.
    vi.spyOn(Date, "now").mockImplementation(
      () => snapshot.mtimeMs + (++inspection < 40 ? 5000 : 5001),
    );
    const release = await claimDaemonOwnership(directory);
    try {
      expect(await fs.readFile(owner, "utf8")).toBe(String(process.pid));
    } finally {
      await release();
    }
  });

  test("preserves a recent invalid owner while its grace period has not elapsed", async () => {
    const fs =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    const directory = getConfigDir();
    await mkdir(directory, { recursive: true });
    const owner = join(directory, "local-control-plane.owner");
    await writeFile(owner, "");
    const snapshot = await fs.stat(owner);
    vi.spyOn(Date, "now").mockReturnValue(snapshot.mtimeMs + 5000);
    await expect(claimDaemonOwnership(directory)).rejects.toThrow(/Timed out/);
    expect(await fs.readFile(owner, "utf8")).toBe("");
  });

  test("preserves a replacement live owner when its old snapshot is dead", async () => {
    const directory = getConfigDir();
    await mkdir(directory, { recursive: true });
    const owner = join(directory, "local-control-plane.owner");
    await writeFile(owner, String(process.pid));
    // A stale reader's old PID arrives after a new owner replaced the file.
    vi.mocked(readFile).mockResolvedValueOnce("42");
    const actualKill = process.kill;
    vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
      if (pid === 42)
        throw Object.assign(new Error("exited"), { code: "ESRCH" });
      return actualKill(pid, signal);
    });
    await expect(claimDaemonOwnership(directory)).rejects.toThrow(
      "already running",
    );
    expect(await readFile(owner, "utf8")).toBe(String(process.pid));
  });

  test("serializes another claimant while stale ownership is being reclaimed", async () => {
    const fs =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    const directory = getConfigDir();
    await mkdir(directory, { recursive: true });
    const owner = join(directory, "local-control-plane.owner");
    await writeFile(owner, "42");
    const actualKill = process.kill;
    vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
      if (pid === 42)
        throw Object.assign(new Error("exited"), { code: "ESRCH" });
      return actualKill(pid, signal);
    });
    let contender: Promise<() => Promise<void>> | undefined;
    vi.mocked(stat).mockImplementationOnce(async () => {
      expect(
        await fs.readFile(
          join(directory, "local-control-plane.owner.guard"),
          "utf8",
        ),
      ).toBe(String(process.pid));
      contender = claimDaemonOwnership(directory);
      return await fs.stat(owner);
    });
    const first = claimDaemonOwnership(directory);
    const firstResult = first.then(
      (release) => ({ release }),
      (error: unknown) => ({ error }),
    );
    await expect.poll(() => contender !== undefined).toBe(true);
    if (!contender) throw new Error("Missing concurrent claimant");
    const results = await Promise.all([
      firstResult,
      contender.then(
        (release) => ({ release }),
        (error: unknown) => ({ error }),
      ),
    ]);
    expect(results.filter((result) => "release" in result)).toHaveLength(1);
    expect(results.filter((result) => "error" in result)).toHaveLength(1);
    expect(await fs.readFile(owner, "utf8")).toBe(String(process.pid));
    const [release] = results.flatMap((result) =>
      "release" in result ? [result.release] : [],
    );
    await release?.();
  });

  test("preserves ownership when a short arbitration guard was interrupted", async () => {
    const directory = getConfigDir();
    await mkdir(directory, { recursive: true });
    const guard = join(directory, "local-control-plane.owner.guard");
    const owner = join(directory, "local-control-plane.owner");
    await writeFile(guard, "42");
    await writeFile(owner, String(process.pid));
    const actualKill = process.kill;
    vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
      if (pid === 42)
        throw Object.assign(new Error("exited"), { code: "ESRCH" });
      return actualKill(pid, signal);
    });
    await expect(claimDaemonOwnership(directory)).rejects.toThrow(
      "arbitration was interrupted",
    );
    expect(await readFile(owner, "utf8")).toBe(String(process.pid));
    expect(await readFile(guard, "utf8")).toBe("42");
  });

  test("reclaims an old owner lock whose live PID never published discovery (CLI-5WG)", async () => {
    const directory = getConfigDir();
    await mkdir(directory, { recursive: true });
    const owner = join(directory, "local-control-plane.owner");
    // A live PID that is not a Local daemon, as after an unclean exit and PID reuse.
    await writeFile(owner, String(process.ppid));
    const old = new Date(Date.now() - 10 * 60_000);
    await utimes(owner, old, old);
    const release = await claimDaemonOwnership(directory);
    expect(await readFile(owner, "utf8")).toBe(String(process.pid));
    await release();
  });

  test("keeps an old owner lock whose PID owns discovery", async () => {
    const directory = getConfigDir();
    await mkdir(directory, { recursive: true });
    const owner = join(directory, "local-control-plane.owner");
    await writeFile(owner, String(process.ppid));
    const old = new Date(Date.now() - 10 * 60_000);
    await utimes(owner, old, old);
    await writeLocalDaemonState(directory, {
      host: "127.0.0.1",
      port: 9,
      pid: process.ppid,
      token: "live",
      version: 1,
    });
    await expect(claimDaemonOwnership(directory)).rejects.toMatchObject({
      name: "CliError",
      message: expect.stringContaining("local daemon stop"),
    });
    expect(await readFile(owner, "utf8")).toBe(String(process.ppid));
  });

  test("propagates an unreadable owner without removing it", async () => {
    const directory = getConfigDir();
    await mkdir(directory, { recursive: true });
    const owner = join(directory, "local-control-plane.owner");
    await writeFile(owner, "42");
    vi.mocked(readFile).mockRejectedValueOnce(
      Object.assign(new Error("denied"), { code: "EACCES" }),
    );
    await expect(claimDaemonOwnership(directory)).rejects.toThrow("denied");
    expect(await readFile(owner, "utf8")).toBe("42");
  });
});

describe("Local daemon shutdown ownership reads", () => {
  const state = {
    host: "127.0.0.1",
    port: 8969,
    pid: process.pid,
    token: "stopping",
    version: 1,
  };

  test("retries a transient owner read error while the stopped daemon releases its file", async () => {
    const fs =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    const directory = getConfigDir();
    await mkdir(directory, { recursive: true });
    const owner = join(directory, "local-control-plane.owner");
    await writeFile(owner, String(process.pid));
    vi.mocked(readFile)
      .mockImplementationOnce(fs.readFile)
      .mockImplementationOnce(async () => {
        await fs.rm(owner);
        throw Object.assign(new Error("owner deletion in progress"), {
          code: "EPERM",
        });
      });
    await expect(waitForLocalDaemonShutdown(state)).resolves.toBeUndefined();
  });

  test.each(["EPERM", "EACCES"])(
    "preserves an owner when reads remain denied with %s",
    async (code) => {
      const fs =
        await vi.importActual<typeof import("node:fs/promises")>(
          "node:fs/promises",
        );
      const directory = getConfigDir();
      await mkdir(directory, { recursive: true });
      const owner = join(directory, "local-control-plane.owner");
      await writeFile(owner, String(process.pid));
      const denied = Object.assign(new Error("owner remains unreadable"), {
        code,
      });
      vi.mocked(readFile).mockRejectedValue(denied);
      try {
        await expect(waitForLocalDaemonShutdown(state)).rejects.toBe(denied);
        expect(await fs.readFile(owner, "utf8")).toBe(String(process.pid));
      } finally {
        vi.mocked(readFile).mockImplementation(fs.readFile);
      }
    },
  );
});
