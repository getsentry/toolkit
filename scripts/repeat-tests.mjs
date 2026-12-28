/**
 * Runs the Vitest files a pull request adds or changes several times on a busy
 * machine, so a flaky test fails in the pull request that brings it in.
 *
 * Each run is a new Vitest process, because repeats inside one process share
 * loaded modules and hide slow first imports. One spinning thread per CPU
 * keeps the machine busy, so work that a test assumes is instant is not.
 *
 * Usage: node scripts/repeat-tests.mjs <project directory> <JSON array of test files>
 */
import { spawnSync } from "node:child_process";
import { availableParallelism } from "node:os";
import { relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

const RUNS = 10;

/** No run starts after this, so a pull request with many tests stays quick. */
const BUDGET_MS = 5 * 60_000;

/**
 * Calls `runTests` until it fails, `RUNS` is reached, or time is up.
 *
 * @param runTests - Runs the tests once; returns whether they passed
 * @param now - Milliseconds since any fixed point
 */
export function repeat(runTests, now = () => performance.now()) {
  const start = now();
  let runs = 0;
  while (runs < RUNS && (runs === 0 || now() - start < BUDGET_MS)) {
    runs += 1;
    if (!runTests()) return { runs, passed: false };
  }
  return { runs, passed: true };
}

function main([project, files]) {
  const cwd = resolve(import.meta.dirname, "..", project);
  const tests = JSON.parse(files).map((file) =>
    relative(cwd, resolve(import.meta.dirname, "..", file)),
  );
  const load = Array.from(
    { length: availableParallelism() },
    () => new Worker("for (;;);", { eval: true }),
  );
  const { runs, passed } = repeat(() => {
    const { status, stdout, stderr } = spawnSync(
      "pnpm",
      ["exec", "vitest", "run", "--passWithNoTests", ...tests],
      { cwd, encoding: "utf8", maxBuffer: Infinity },
    );
    if (status !== 0) process.stdout.write(`${stdout}${stderr}`);
    return status === 0;
  });
  for (const worker of load) void worker.terminate();
  if (passed) {
    console.log(`Passed ${runs} of ${runs} runs: ${tests.join(", ")}`);
    return;
  }
  console.error(
    `Run ${runs} failed. If "Test project" passes, these tests are flaky: ` +
      "wait for what the test needs instead of a fixed time or number of steps.",
  );
  process.exitCode = 1;
}

const scriptPath = process.argv.at(1);
if (
  scriptPath !== undefined &&
  import.meta.url === pathToFileURL(resolve(scriptPath)).href
) {
  main(process.argv.slice(2));
}
