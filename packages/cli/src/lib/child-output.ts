/**
 * Reads a child process's output line by line, for commands that write it
 * as `output` records with `--json` instead of passing it to the terminal:
 * `monitor run` and `local run`.
 */

import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";

/** Which stream of the child a line came from. */
export type ChildOutputStream = "stdout" | "stderr";

/** Called with each line the child writes, without its line ending. */
export type ChildOutputLineHandler = (
  stream: ChildOutputStream,
  text: string,
) => void;

/** Call `onLine` with each line of `stream`, and settle when it ends. */
async function readLines(
  stream: Readable | null,
  onLine: (text: string) => void,
): Promise<void> {
  if (!stream) {
    return;
  }
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  lines.on("line", onLine);
  await once(lines, "close");
}

/**
 * Call `onLine` with each line of the child's stdout and stderr, and settle
 * when both end. The child must have been spawned with them piped.
 */
export async function readChildOutputLines(
  child: ChildProcess,
  onLine: ChildOutputLineHandler,
): Promise<void> {
  await Promise.all([
    readLines(child.stdout, (text) => onLine("stdout", text)),
    readLines(child.stderr, (text) => onLine("stderr", text)),
  ]);
}
