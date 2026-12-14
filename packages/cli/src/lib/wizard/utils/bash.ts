/**
 * Run a shell command for a wizard step, such as the Android Gradle build.
 *
 * Ported from sentry-wizard's `utils/bash.ts` without its `sentry-cli`
 * install and version checks: the wizard runs through `sentry`, so there is
 * no other CLI to find or install.
 */

import { type ExecException, exec } from "node:child_process";

/** The error {@link execute} rejects with: Node's, plus the command's output. */
export type ExecuteError = ExecException & { stdout: string; stderr: string };

/**
 * Run `command` in a shell and resolve with its stdout. When the command
 * fails, reject with an {@link ExecuteError} that carries its stdout and
 * stderr, so the caller can show the command's own error.
 */
export function execute(command: string): Promise<string> {
  return new Promise((resolve, reject) => {
    exec(command, (error, stdout, stderr) => {
      if (error) {
        reject(Object.assign(error, { stdout, stderr }));
        return;
      }

      resolve(stdout);
    });
  });
}
