/**
 * Stop the apps of a background run that was killed before it could stop them
 * itself. A PID can belong to another process by then, so an app is stopped
 * only when its start time shows that it is the one the run started.
 */

import { execFile, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";
import { appIsRunning } from "../../lib/child-signals.js";
import { logger } from "../../lib/logger.js";
import type { LocalProcess } from "../../output-schemas/local.js";
import { endProcessTree, stopProcessGroup } from "./stop-app.js";

/** A process as its run reports it to the daemon. */
export type ReportedProcess = LocalProcess & {
  /** What {@link readStartId} gave when it started. */
  startId?: string | undefined;
};

/** Windows stamps a new process with a clock that can lag this much. */
const WINDOWS_CLOCK_LAG_MS = 50;

/** Longest that starting a process takes. */
const WINDOWS_SPAWN_MS = 5000;

/** State and start time, in clock ticks since boot, from `/proc`. */
function readProcStat(
  pid: number,
): Record<"state" | "start", string | undefined> {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  // The command name in parentheses can hold spaces and `)`.
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  return { state: fields[0], start: fields[19] };
}

/**
 * When the OS started `pid`, in a form that only compares with itself, or
 * `undefined` when it can't tell. Not for Windows, where asking takes long.
 */
export function readStartId(pid: number | undefined): string | undefined {
  if (pid === undefined || process.platform === "win32") {
    return undefined;
  }
  try {
    if (process.platform === "linux") {
      return readProcStat(pid).start;
    }
    const start = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 1000,
    });
    return start.trim() || undefined;
  } catch (error) {
    logger.debug(`Could not read when ${pid} started`, error);
    return undefined;
  }
}

function exists(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Whether `pid` runs. One that has ended but whose parent never collects it,
 * as in a container without an init process, does not.
 */
export function isAlive(pid: number): boolean {
  if (!exists(pid)) {
    return false;
  }
  try {
    return process.platform !== "linux" || readProcStat(pid).state !== "Z";
  } catch (error) {
    logger.debug(`Could not read the state of ${pid}`, error);
    return true;
  }
}

/**
 * Stop the processes of a run that is gone.
 *
 * @param lastSeen - When the run was last known to be there, epoch milliseconds
 * @returns The ones that still run because they could not be confirmed
 */
export async function stopLeftovers(
  processes: readonly ReportedProcess[],
  lastSeen: number,
): Promise<ReportedProcess[]> {
  const stopped = await Promise.all(
    processes.map((process) => stopLeftover(process, lastSeen)),
  );
  return processes.filter((_, index) => !stopped[index]);
}

/** Returns false for one that runs but could not be confirmed. */
async function stopLeftover(
  { pid, startId, startedAt }: ReportedProcess,
  lastSeen: number,
): Promise<boolean> {
  if (pid === undefined || !Number.isSafeInteger(pid) || pid <= 1) {
    return true;
  }
  if (process.platform === "win32") {
    return await stopWindowsLeftover(pid, startedAt ?? Infinity, lastSeen);
  }
  if (!exists(pid)) {
    // What it started can outlive it, and nothing tells whose that is.
    return !appIsRunning(pid);
  }
  const current = readStartId(pid);
  if (startId === undefined || current === undefined) {
    return false;
  }
  if (current === startId) {
    await stopProcessGroup(pid);
  }
  return true;
}

/**
 * Windows ends the shell `pid` with its run, but not the app under it, which
 * keeps the shell's PID as its parent. The run kept that PID from being
 * reused, so what `pid` started while the run was there is the run's.
 */
async function stopWindowsLeftover(
  pid: number,
  startedAt: number,
  lastSeen: number,
): Promise<boolean> {
  const query = `Get-CimInstance Win32_Process -ErrorAction Stop -Filter 'ProcessId=${pid} or ParentProcessId=${pid}' | ForEach-Object { "$($_.ProcessId) $([DateTimeOffset]::new($_.CreationDate).ToUnixTimeMilliseconds())" }`;
  try {
    const { stdout } = await promisify(execFile)(
      "powershell",
      ["-NoProfile", "-NonInteractive", "-Command", query],
      { windowsHide: true },
    );
    const found = stdout
      .trim()
      .split(/\r?\n/)
      .map((line) => line.split(" ").map(Number))
      .map(([id = 0, start = 0]) => ({ id, start }));
    const earliest = startedAt - WINDOWS_CLOCK_LAG_MS;
    const shell = found.find(({ id }) => id === pid);
    const isShellOurs =
      shell !== undefined &&
      shell.start >= earliest &&
      shell.start <= startedAt + WINDOWS_SPAWN_MS;
    // Another process that has the PID now can have started others.
    const latest = isShellOurs
      ? lastSeen
      : Math.min(lastSeen, (shell?.start ?? Infinity) - 1);
    const ours = isShellOurs
      ? [shell]
      : found.filter(({ start }) => start >= earliest && start <= latest);
    const ended = await Promise.all(ours.map(({ id }) => endProcessTree(id)));
    return ended.every(Boolean);
  } catch (error) {
    logger.debug(`Could not look for what ${pid} started`, error);
    return false;
  }
}

/** The processes in a session whose run was killed; see {@link stopLeftovers}. */
export function leftoversOf(processes: readonly LocalProcess[] = []) {
  return processes.filter(
    ({ pid, runPid }) =>
      pid !== undefined && runPid !== undefined && !isAlive(runPid),
  );
}

/** Say which processes were left running, and how to stop them. */
export function describeLeftovers(leftovers: readonly LocalProcess[]): string {
  const names = leftovers.map(({ name, pid }) => `${name} (PID ${pid})`);
  const stop = leftovers.map(({ pid }) =>
    process.platform === "win32"
      ? `taskkill /T /F /PID ${pid}`
      : `kill -- -${pid}`,
  );
  return `Left running: ${names.join(", ")}. The run that started it was killed, and nothing confirms that the PID is still that app's. If it is, stop it with: ${stop.join("; ")}`;
}
