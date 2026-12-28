/**
 * Run a process's `readiness_probe`, on process-compose's schedule: the first
 * check after the initial delay, then one each period for as long as the
 * process runs.
 */

import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { signalApp } from "../../lib/child-signals.js";
import { logger } from "../../lib/logger.js";

/** What a probe checks: a command's exit code, or an HTTP status. */
export type ProbeCheck =
  | { command: string; cwd: string }
  | { url: string; headers: Record<string, string>; status: number };

export type ReadinessProbe = {
  check: ProbeCheck;
  initialDelaySeconds: number;
  periodSeconds: number;
  timeoutSeconds: number;
  /** How many failures in a row stop the process. */
  failureThreshold: number;
};

type ProbeOptions = {
  env: Record<string, string | undefined>;
  shell: boolean | string;
  /** Called after each check, with why it failed if it did. */
  onCheck: (failure: string | undefined) => void;
  /** Called once, when the failures in a row reach the threshold. */
  onGiveUp: (failure: string) => void;
};

/** Run a command to its end, and say why it failed if it did. */
function checkCommand(
  { command, cwd }: { command: string; cwd: string },
  { env, shell }: ProbeOptions,
  signal: AbortSignal,
): Promise<string | undefined> {
  return new Promise((done) => {
    // Its own group, so a stop reaches the command and not only its shell.
    const detached = process.platform !== "win32";
    const child = spawn(command, [], {
      cwd,
      env,
      shell,
      detached,
      stdio: "ignore",
      windowsHide: true,
    });
    const kill = () => signalApp(child, "SIGKILL", detached);
    signal.addEventListener("abort", kill, { once: true });
    const end = (failure: string | undefined) => {
      signal.removeEventListener("abort", kill);
      done(signal.aborted ? `"${command}" took too long` : failure);
    };
    child.on("error", (error) => end(error.message));
    child.on("exit", (code) =>
      end(code === 0 ? undefined : `"${command}" exited with code ${code}`),
    );
  });
}

/** Make one check, and say why it failed if it did. */
async function runCheck(
  { check, timeoutSeconds }: ReadinessProbe,
  options: ProbeOptions,
  stop: AbortSignal,
): Promise<string | undefined> {
  const signal = AbortSignal.any([
    stop,
    AbortSignal.timeout(timeoutSeconds * 1000),
  ]);
  if ("command" in check) {
    return await checkCommand(check, options, signal);
  }
  try {
    const response = await fetch(check.url, {
      headers: check.headers,
      signal,
    });
    await response.body?.cancel();
    return response.status === check.status
      ? undefined
      : `${check.url} answered ${response.status}`;
  } catch (error) {
    logger.debug(`Readiness check of ${check.url} failed`, error);
    return `${check.url} did not answer`;
  }
}

/**
 * Start a probe.
 *
 * @returns Stops it. No callback runs after that
 */
export function startProbe(
  probe: ReadinessProbe,
  options: ProbeOptions,
): () => void {
  const controller = new AbortController();
  const { signal } = controller;
  const wait = (seconds: number) =>
    delay(seconds * 1000, undefined, { signal }).catch(() => undefined);
  const run = async () => {
    let failures = 0;
    await wait(probe.initialDelaySeconds);
    while (!signal.aborted) {
      const started = Date.now();
      // oxlint-disable-next-line no-await-in-loop -- one check at a time
      const failure = await runCheck(probe, options, signal);
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- the probe can be stopped during the check
      if (signal.aborted) {
        return;
      }
      failures = failure === undefined ? 0 : failures + 1;
      options.onCheck(failure);
      if (failure !== undefined && failures === probe.failureThreshold) {
        options.onGiveUp(failure);
      }
      const elapsed = (Date.now() - started) / 1000;
      // oxlint-disable-next-line no-await-in-loop -- one check at a time
      await wait(Math.max(0, probe.periodSeconds - elapsed));
    }
  };
  void run();
  return () => controller.abort();
}
