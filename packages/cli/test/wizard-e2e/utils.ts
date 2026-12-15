/**
 * Harness for the `sentry wizard` end-to-end tests, ported from
 * getsentry/sentry-wizard's `e2e-tests/utils`.
 *
 * A test copies one app from `test-applications/` to a temporary git
 * repository ({@link createIsolatedTestEnv}), runs the real CLI's `sentry
 * wizard` in it while answering its prompts ({@link withEnv}), and then checks
 * the files the wizard wrote and that the app still builds and runs.
 *
 * The wizard never talks to sentry.io: runs that need a project set
 * `SENTRY_URL` to the local mock Sentry API that `global-setup.ts` starts, and
 * Spotlight runs (`SENTRY_SPOTLIGHT=1`) need no project at all.
 */

import {
  type ChildProcess,
  execFileSync,
  spawn,
  spawnSync,
} from "node:child_process";
import {
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { expect, inject } from "vitest";
import { logger } from "../../src/lib/logger.js";
import { shellQuote } from "../../src/lib/utils.js";
import type { WizardIntegration } from "../../src/lib/wizard/run.js";
import { BUNDLE_BIN_PATH } from "../e2e/bundle-setup.js";
import { TEST_ARGS } from "./constants.js";

const log = logger.withTag("wizard-e2e");

/** Key sequences to answer clack prompts with. */
export const KEYS = {
  UP: "\u001b[A",
  DOWN: "\u001b[B",
  LEFT: "\u001b[D",
  RIGHT: "\u001b[C",
  ENTER: "\r",
  SPACE: " ",
} as const;

/** Default time to wait for one prompt or output, as in clifty. */
const DEFAULT_STEP_TIMEOUT = 10_000;

/** Time a wizard run may take after its last expected output. */
const EXIT_TIMEOUT = 60_000;

/**
 * The command that runs the CLI: `SENTRY_CLI_BINARY` (a native binary, or a
 * `.cjs`/`.js` bundle run with this Node), else the npm bundle that
 * `pnpm run bundle` writes to `dist/bin.cjs`.
 */
function getCliCommand(): [string, ...string[]] {
  const binary = process.env["SENTRY_CLI_BINARY"] || BUNDLE_BIN_PATH;
  if (!existsSync(binary)) {
    throw new Error(
      `No CLI at ${binary}. Run \`pnpm run bundle\` in packages/cli, or set SENTRY_CLI_BINARY.`,
    );
  }
  return /\.[cm]?js$/i.test(binary) ? [process.execPath, binary] : [binary];
}

/**
 * The `sentry wizard` arguments that set up `integration` for the mock
 * Sentry API's org and project. The run logs in with the environment token
 * that {@link wizardEnv} sets for the mock's `SENTRY_URL`.
 */
export function getWizardCommand(integration: WizardIntegration): string[] {
  return [
    "wizard",
    `${TEST_ARGS.ORG_SLUG}/${TEST_ARGS.PROJECT_SLUG}`,
    integration,
  ];
}

/**
 * Answers to every question the React Native wizard asks, except the package
 * manager and, on macOS, `pod install`. It skips `pod install` off macOS, and
 * "Have you successfully sent a test event?" because stdin isn't a terminal.
 */
export const REACT_NATIVE_ANSWER_FLAGS = [
  "--tracing",
  "--profiling",
  "--logs",
  "--replay",
  "--feedback",
  "--run-formatters",
  "--no-mcp",
] as const;

/**
 * This process's environment without Sentry and npm script variables, for
 * the processes a test starts. `pnpm run` sets npm_* variables, which would
 * change how package managers run in the test app.
 */
function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { NEXT_TELEMETRY_DISABLED: "1" };
  for (const [key, value] of Object.entries(process.env)) {
    if (!(key.startsWith("SENTRY_") || key.startsWith("npm_"))) {
      env[key] = value;
    }
  }
  return env;
}

/**
 * CLI config directory of this test file's runs, so they don't read the
 * user's login. The runs log in with an environment token and keep no state.
 */
const CONFIG_DIR = mkdtempSync(join(tmpdir(), "sentry-wizard-e2e-config-"));

/**
 * The environment of a CLI run: its own config directory, and the mock API's
 * login token for its URL. (The CLI sends an environment token only to the
 * host in `SENTRY_URL`.)
 */
function wizardEnv(): NodeJS.ProcessEnv {
  return {
    ...cleanEnv(),
    SENTRY_CONFIG_DIR: CONFIG_DIR,
    SENTRY_URL: inject("sentryUrl"),
    SENTRY_AUTH_TOKEN: TEST_ARGS.LOGIN_TOKEN,
    SENTRY_CLI_NO_TELEMETRY: "1",
    SENTRY_CLI_NO_UPDATE_CHECK: "1",
  };
}

/**
 * Run the CLI with `args` to completion, without answering prompts, such as
 * for `wizard --help`.
 */
export function runCli(args: readonly string[]): {
  exitCode: number | null;
  stdout: string;
  stderr: string;
} {
  const [command, ...commandArgs] = getCliCommand();
  const result = spawnSync(command, [...commandArgs, ...args], {
    env: wizardEnv(),
    encoding: "utf-8",
  });
  return {
    exitCode: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

/**
 * Copy the app `testAppName` from `test-applications/` into a new temporary
 * directory and commit it to a new git repository there, so the wizard sees
 * a clean working tree. Each call makes a new directory.
 *
 * Set `SENTRY_WIZARD_E2E_KEEP_TEMP=true` to keep the directory for debugging.
 */
export function createIsolatedTestEnv(testAppName: string): {
  projectDir: string;
  cleanup: () => void;
} {
  const sourceDir = resolve(
    import.meta.dirname,
    "test-applications",
    testAppName,
  );
  const projectDir = mkdtempSync(
    join(tmpdir(), `sentry-wizard-e2e-${testAppName}-`),
  );
  cpSync(sourceDir, projectDir, { recursive: true });
  initGit(projectDir);
  log.info(`Created isolated test env at ${projectDir}`);

  const cleanup = () => {
    if (process.env["SENTRY_WIZARD_E2E_KEEP_TEMP"] === "true") {
      log.info(`Keeping temp directory for debugging: ${projectDir}`);
      return;
    }
    rmSync(projectDir, { recursive: true, force: true });
  };
  return { projectDir, cleanup };
}

/** Commit everything in `projectDir` to a new git repository. */
function initGit(projectDir: string): void {
  execFileSync("git", ["init", "--quiet"], { cwd: projectDir, stdio: "pipe" });
  commitAll(projectDir);
}

/**
 * Commit every change in `projectDir`, such as before a second wizard run,
 * so the wizard sees a clean working tree.
 */
export function commitAll(projectDir: string): void {
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: projectDir, stdio: "pipe" });
  git("add", "-A");
  git(
    "-c",
    "user.email=test@test.sentry.io",
    "-c",
    "user.name=Test",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--quiet",
    "--allow-empty",
    "-m",
    "commit",
  );
}

type InteractionStep = {
  /** Text the output must contain, after the previous step's match. */
  output: string;
  timeout: number;
  /** Keys to type once `output` appears; unset for `expectOutput`. */
  response?: readonly string[];
};

/**
 * Scripted answers to the wizard's prompts, in the shape of clifty's
 * `defineInteraction()` builder that sentry-wizard's tests used.
 */
class Interaction {
  readonly #steps: InteractionStep[] = [];
  readonly #cwd: string;
  readonly #env: NodeJS.ProcessEnv;
  readonly #debug: boolean;
  #stdout = "";

  constructor(cwd: string, env: NodeJS.ProcessEnv, debug: boolean) {
    this.#cwd = cwd;
    this.#env = env;
    this.#debug = debug;
  }

  /**
   * The output of the last {@link run}, such as to check that the wizard
   * didn't print a warning.
   */
  get stdout(): string {
    return this.#stdout;
  }

  /** Wait for the prompt `output`, then answer it with `respondWith`. */
  whenAsked(
    output: string,
    options: { timeout?: number } = {},
  ): { respondWith: (...keys: string[]) => Interaction } {
    return {
      respondWith: (...keys: string[]) => {
        this.#steps.push({
          output,
          timeout: options.timeout ?? DEFAULT_STEP_TIMEOUT,
          response: keys,
        });
        return this;
      },
    };
  }

  /** Wait for `output` without answering anything. */
  expectOutput(output: string, options: { timeout?: number } = {}): this {
    this.#steps.push({
      output,
      timeout: options.timeout ?? DEFAULT_STEP_TIMEOUT,
    });
    return this;
  }

  /**
   * Run the CLI with `args`, go through the steps, and resolve to its exit
   * code. Rejects when a step's output doesn't appear in time.
   */
  async run(args: readonly string[]): Promise<number> {
    const [command, ...commandArgs] = getCliCommand();
    const child = spawn(command, [...commandArgs, ...args], {
      cwd: this.#cwd,
      env: this.#env,
      stdio: "pipe",
    });
    this.#stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      this.#stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    if (this.#debug) {
      child.stdout.pipe(process.stdout);
      child.stderr.pipe(process.stderr);
    }
    const exited = new Promise<number>((resolveExit, rejectExit) => {
      child.once("error", rejectExit);
      child.once("close", (code, signal) =>
        code === null
          ? rejectExit(new Error(`Wizard was killed by ${signal ?? "?"}`))
          : resolveExit(code),
      );
    });

    // With no prompt to answer, the input ends at once, so a question the
    // wizard asks anyway fails the run instead of waiting for an answer.
    if (!this.#steps.some((step) => step.response)) {
      child.stdin.end();
    }
    try {
      let cursor = 0;
      for (const step of this.#steps) {
        // oxlint-disable-next-line no-await-in-loop -- answers the wizard's prompts in the order it asks them
        cursor = await waitForOutput(() => this.#stdout, cursor, step, exited);
        for (const key of step.response ?? []) {
          child.stdin.write(key);
        }
      }
      child.stdin.end();
      const exitCode = await withTimeout(
        exited,
        EXIT_TIMEOUT,
        "Wizard did not exit after its last step",
      );
      if (exitCode !== 0) {
        log.error(
          `Wizard exited with ${exitCode}.\nstdout:\n${this.#stdout}\nstderr:\n${stderr}`,
        );
      }
      return exitCode;
    } catch (error) {
      child.kill("SIGKILL");
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}\n\nstdout:\n${this.#stdout}\nstderr:\n${stderr}`,
      );
    }
  }
}

/**
 * Wait until `read()` contains `step.output` at or after `cursor`, and
 * return the index just after the match. Rejects on timeout, or when the
 * process exits first.
 */
async function waitForOutput(
  read: () => string,
  cursor: number,
  step: InteractionStep,
  exited: Promise<number>,
): Promise<number> {
  const deadline = Date.now() + step.timeout;
  let exitCode: number | undefined;
  exited.then(
    (code) => {
      exitCode = code;
    },
    () => {
      exitCode = -1;
    },
  );
  for (;;) {
    const index = read().indexOf(step.output, cursor);
    if (index !== -1) {
      return index + step.output.length;
    }
    if (exitCode !== undefined) {
      throw new Error(
        `Wizard exited with ${exitCode} while waiting for: ${step.output}`,
      );
    }
    if (Date.now() > deadline) {
      throw new Error(
        `Timed out after ${step.timeout} ms waiting for: ${step.output}`,
      );
    }
    // oxlint-disable-next-line no-await-in-loop -- polls the child's output until it appears
    await new Promise((resolveSleep) => setTimeout(resolveSleep, 50));
  }
}

/** `promise`, or a rejection with `message` after `ms`. */
async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  message: string,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, rejectTimeout) => {
        timer = setTimeout(() => rejectTimeout(new Error(message)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Start describing a wizard run in `cwd`, with `env` added to its
 * environment. Set `debug` (or `SENTRY_WIZARD_E2E_DEBUG=true`) to stream the
 * wizard's output.
 */
export function withEnv(options: {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  debug?: boolean;
}): {
  defineInteraction: () => Interaction;
} {
  return {
    defineInteraction: () =>
      new Interaction(
        options.cwd,
        { ...wizardEnv(), ...options.env },
        options.debug ?? process.env["SENTRY_WIZARD_E2E_DEBUG"] === "true",
      ),
  };
}

/** A command started in a test app, such as `npm run dev`. */
class ProcessRunner {
  readonly #child: ChildProcess;
  #output = "";

  constructor(
    command: string,
    args: readonly string[],
    options: { cwd: string },
  ) {
    this.#child = spawn(command, args, {
      cwd: options.cwd,
      env: cleanEnv(),
      stdio: "pipe",
      // Own process group, so kill() also stops the servers npm starts.
      detached: process.platform !== "win32",
    });
    this.#child.stdout?.on("data", (chunk: Buffer) => {
      this.#output += chunk.toString();
    });
    this.#child.stderr?.on("data", (chunk: Buffer) => {
      this.#output += chunk.toString();
    });
  }

  /** Resolves to whether the command exits with `statusCode` in time. */
  async waitForStatusCode(
    statusCode: number,
    options: { timeout?: number } = {},
  ): Promise<boolean> {
    const exited = new Promise<number | null>((resolveExit, rejectExit) => {
      this.#child.once("error", rejectExit);
      this.#child.once("exit", resolveExit);
    });
    try {
      const code = await withTimeout(
        exited,
        options.timeout ?? 60_000,
        `Timed out waiting for exit code ${statusCode}`,
      );
      if (code !== statusCode) {
        log.error(`Exited with ${code ?? "a signal"}:\n${this.#output}`);
      }
      return code === statusCode;
    } finally {
      this.kill();
    }
  }

  /** Resolves to whether the command prints `output` in time. */
  async waitForOutput(
    output: string,
    options: { timeout?: number } = {},
  ): Promise<boolean> {
    const deadline = Date.now() + (options.timeout ?? 60_000);
    while (Date.now() < deadline) {
      if (this.#output.includes(output)) {
        return true;
      }
      if (this.#child.exitCode !== null) {
        break;
      }
      // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
      await new Promise((resolveSleep) => setTimeout(resolveSleep, 100));
    }
    log.error(`Did not print "${output}":\n${this.#output}`);
    return false;
  }

  /** Stop the command and everything it started. */
  kill(): void {
    if (this.#child.exitCode !== null || this.#child.pid === undefined) {
      return;
    }
    try {
      if (process.platform === "win32") {
        this.#child.kill();
      } else {
        process.kill(-this.#child.pid, "SIGKILL");
      }
    } catch (error) {
      log.debug("Could not stop process", error);
    }
  }
}

/** Check that `filePath` contains each of `content`. */
export function checkFileContents(
  filePath: string,
  content: string | readonly string[],
): void {
  const fileContent = readFileSync(filePath, "utf-8");
  for (const c of typeof content === "string" ? [content] : content) {
    expect(fileContent).toContain(c);
  }
}

export function checkFileExists(filePath: string): void {
  expect(existsSync(filePath), `${filePath} exists`).toBe(true);
}

export function checkFileDoesNotExist(filePath: string): void {
  expect(existsSync(filePath), `${filePath} does not exist`).toBe(false);
}

/**
 * Check that the project's `package.json` lists `packageName` in its
 * dependencies (or, with `devDependency`, its dev dependencies).
 */
export function checkPackageJson(
  projectDir: string,
  packageName: string,
  devDependency = false,
): void {
  const packageJson = JSON.parse(
    readFileSync(join(projectDir, "package.json"), "utf-8"),
  ) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const version =
    packageJson.dependencies?.[packageName] ??
    (devDependency ? packageJson.devDependencies?.[packageName] : undefined);
  expect(version, `${packageName} in package.json`).toBeTruthy();
}

/** Check that `.env.sentry-build-plugin` has the minted org auth token. */
export function checkEnvBuildPlugin(projectDir: string): void {
  checkFileContents(
    join(projectDir, ".env.sentry-build-plugin"),
    `SENTRY_AUTH_TOKEN=${TEST_ARGS.AUTH_TOKEN}`,
  );
}

/** Check that `npm run build` succeeds. */
export async function checkIfBuilds(projectDir: string): Promise<void> {
  const runner = new ProcessRunner("npm", ["run", "build"], {
    cwd: projectDir,
  });
  expect(await runner.waitForStatusCode(0, { timeout: 120_000 })).toBe(true);
}

/**
 * Check that `npx expo export` bundles the JavaScript of the Expo app in
 * `projectDir` for `platform`, without a native build.
 */
export async function checkIfExpoBundles(
  projectDir: string,
  platform: "android" | "ios" | "web",
): Promise<void> {
  const runner = new ProcessRunner(
    "npx",
    ["expo", "export", "--platform", platform],
    { cwd: projectDir },
  );
  expect(await runner.waitForStatusCode(0, { timeout: 300_000 })).toBe(true);
}

/**
 * Check that `npx react-native bundle` bundles the JavaScript of the bare
 * React Native app in `projectDir` for `platform`, with its source map, as a
 * Release build's bundle step does, without a native build, and that the
 * bundle has a Sentry debug ID. Writes to `build/<platform>/`, which the
 * app's `.gitignore` ignores.
 */
export async function checkIfReactNativeBundles(
  projectDir: string,
  platform: "android" | "ios",
): Promise<void> {
  const outDir = join(projectDir, "build", platform);
  mkdirSync(outDir, { recursive: true });
  const runner = new ProcessRunner(
    "npx",
    [
      "react-native",
      "bundle",
      "--platform",
      platform,
      "--dev",
      "false",
      "--entry-file",
      "index.js",
      "--bundle-output",
      join(outDir, `index.${platform}.bundle`),
      "--sourcemap-output",
      join(outDir, `index.${platform}.bundle.map`),
      "--assets-dest",
      outDir,
    ],
    { cwd: projectDir },
  );
  expect(await runner.waitForStatusCode(0, { timeout: 300_000 })).toBe(true);
  // The Sentry Metro serializer that `withSentryConfig` adds writes it.
  expect(
    readFileSync(join(outDir, `index.${platform}.bundle`), "utf-8"),
  ).toMatch(/^\/\/# debugId=[0-9a-f-]{36}$/m);
}

/**
 * Check that `./gradlew assembleDebug` builds the Android app in
 * `projectDir`. Release builds would upload ProGuard mappings to Sentry.
 */
export async function checkIfAndroidBuilds(projectDir: string): Promise<void> {
  const runner = new ProcessRunner("./gradlew", ["assembleDebug"], {
    cwd: projectDir,
  });
  expect(await runner.waitForStatusCode(0, { timeout: 600_000 })).toBe(true);
}

/**
 * The Xcode project an `xcodebuild` helper builds: a workspace (such as
 * CocoaPods') or a project, and the scheme, whose app is named like it.
 */
export type XcodeBuildTarget = {
  /**
   * Directory `xcodebuild` runs in. DerivedData and the logs go to its
   * `build/`, which the app's `.gitignore` must ignore.
   */
  dir: string;
  /** Scheme to build. */
  scheme: string;
} & (
  | { /** `.xcworkspace` in `dir`. */ workspace: string; project?: never }
  | { /** `.xcodeproj` in `dir`. */ project: string; workspace?: never }
);

/** What {@link checkIfIosBuilds} built. */
export type IosBuild = {
  /** `xcodebuild`'s output, including the output of the build phases. */
  log: string;
  /** The built `.app`; its dSYM, when built, is next to it. */
  appPath: string;
};

/** How many lines of a failed command's log {@link runLogged} prints. */
const XCODEBUILD_LOG_TAIL_LINES = 150;

/**
 * Time for one `xcodebuild` run, or a command that runs one: below the
 * suite's 15-minute test timeout, so a run that hangs still prints the end
 * of its log.
 */
const XCODEBUILD_TIMEOUT = 840_000;

/**
 * Run `command` with `args` in `cwd`, writing its output to `logPath`, check
 * that it exits with exit code 0, and return the output. When it fails or
 * runs longer than {@link XCODEBUILD_TIMEOUT}, it logs the end of the output
 * first.
 */
async function runLogged(
  command: string,
  args: readonly string[],
  {
    cwd,
    env,
    logPath,
  }: { cwd: string; env: NodeJS.ProcessEnv; logPath: string },
): Promise<string> {
  const logFd = openSync(logPath, "w");
  const child = spawn(command, args, {
    cwd,
    env,
    stdio: ["ignore", logFd, logFd],
  });
  closeSync(logFd);
  const exited = new Promise<string>((resolveExit, rejectExit) => {
    child.once("error", rejectExit);
    child.once("exit", (code, signal) =>
      resolveExit(code === null ? `killed by ${signal}` : `exit code ${code}`),
    );
  });
  let result: string;
  try {
    result = await withTimeout(
      exited,
      XCODEBUILD_TIMEOUT,
      `did not finish in ${XCODEBUILD_TIMEOUT} ms`,
    );
  } catch (error) {
    result = error instanceof Error ? error.message : String(error);
  } finally {
    child.kill("SIGKILL");
  }
  const output = readFileSync(logPath, "utf-8");
  if (result !== "exit code 0") {
    const tail = output
      .split("\n")
      .slice(-XCODEBUILD_LOG_TAIL_LINES)
      .join("\n");
    log.error(
      `${command}: ${result}. Last ${XCODEBUILD_LOG_TAIL_LINES} lines of its log:\n${tail}`,
    );
  }
  expect(result, command).toBe("exit code 0");
  return output;
}

/**
 * Run `xcodebuild` on `target` with `args`, writing its output to
 * `build/<logName>`, check that it exits with exit code 0, and return the
 * output. Every run uses the same DerivedData in `build/`, so a build reuses
 * the packages an earlier run resolved, unless `defaultDerivedData` leaves
 * `-derivedDataPath` out, as a command a user copies does.
 */
async function runXcodebuild(
  target: XcodeBuildTarget,
  args: readonly string[],
  {
    logName,
    env,
    defaultDerivedData = false,
  }: { logName: string; env: NodeJS.ProcessEnv; defaultDerivedData?: boolean },
): Promise<string> {
  const buildDir = join(target.dir, "build");
  mkdirSync(buildDir, { recursive: true });
  return await runLogged(
    "xcodebuild",
    [
      ...(target.workspace === undefined
        ? ["-project", target.project]
        : ["-workspace", target.workspace]),
      "-scheme",
      target.scheme,
      ...(defaultDerivedData
        ? []
        : ["-derivedDataPath", join(buildDir, "DerivedData")]),
      ...args,
    ],
    {
      cwd: target.dir,
      env: { ...cleanEnv(), ...env },
      logPath: join(buildDir, logName),
    },
  );
}

/**
 * Check that `xcodebuild -resolvePackageDependencies` resolves the Swift
 * packages of `target`, so that {@link checkIfIosBuilds} times the build
 * alone. With `defaultDerivedData`, it resolves them into Xcode's default
 * DerivedData instead of `build/`, for a later command that has no
 * `-derivedDataPath`. The log goes to `build/xcodebuild-resolve.log`.
 */
export async function checkIfSwiftPackagesResolve(
  target: XcodeBuildTarget,
  { defaultDerivedData = false }: { defaultDerivedData?: boolean } = {},
): Promise<void> {
  await runXcodebuild(target, ["-resolvePackageDependencies"], {
    logName: "xcodebuild-resolve.log",
    env: {},
    defaultDerivedData,
  });
}

/**
 * Check that `xcodebuild test` runs the tests of `target`'s scheme on the
 * simulator `destination`, such as
 * `platform=iOS Simulator,name=iPhone 17 Pro`, without code signing. The log
 * goes to `build/xcodebuild-test.log`.
 */
export async function checkIfIosTestsPass(
  target: XcodeBuildTarget,
  destination: string,
): Promise<void> {
  await runXcodebuild(
    target,
    ["-destination", destination, "CODE_SIGNING_ALLOWED=NO", "test"],
    { logName: "xcodebuild-test.log", env: {} },
  );
}

/**
 * Check that the shell command `command`, such as one the wizard printed for
 * the user to run, exits with exit code 0 when `/bin/sh` runs it in `dir`,
 * and return its output. It gets this process's environment without Sentry
 * variables, and `PWD` set to `dir`. The log goes to `dir/build/<logName>`,
 * which the app's `.gitignore` must ignore.
 */
export async function runShellCommand(
  dir: string,
  command: string,
  { logName }: { logName: string },
): Promise<string> {
  const buildDir = join(dir, "build");
  mkdirSync(buildDir, { recursive: true });
  return await runLogged("/bin/sh", ["-c", command], {
    cwd: dir,
    env: { ...cleanEnv(), PWD: dir },
    logPath: join(buildDir, logName),
  });
}

/**
 * Check that `xcodebuild` builds `target` in Release for the iOS Simulator,
 * and return its log and the built app. Run `pod install` first for a
 * CocoaPods workspace. It resolves Swift packages it hasn't yet.
 *
 * It builds only this machine's architecture, without code signing. The
 * build phases get this process's environment without Sentry variables,
 * plus `env`, such as `SENTRY_DISABLE_AUTO_UPLOAD=true` to upload nothing.
 * The log goes to `build/xcodebuild.log`.
 */
export async function checkIfIosBuilds(
  target: XcodeBuildTarget,
  env: NodeJS.ProcessEnv = {},
): Promise<IosBuild> {
  const output = await runXcodebuild(
    target,
    [
      "-configuration",
      "Release",
      "-destination",
      "generic/platform=iOS Simulator",
      `ARCHS=${process.arch === "arm64" ? "arm64" : "x86_64"}`,
      "CODE_SIGNING_ALLOWED=NO",
      "build",
    ],
    { logName: "xcodebuild.log", env },
  );
  return {
    log: output,
    appPath: join(
      target.dir,
      "build/DerivedData/Build/Products/Release-iphonesimulator",
      `${target.scheme}.app`,
    ),
  };
}

/** An object of a `project.pbxproj`, as `plutil` converts it to JSON. */
export type PbxObject = { isa: string } & Record<string, unknown>;

/**
 * `Project.xcodeproj/project.pbxproj` of the app in `projectDir`, parsed by
 * Apple's `plutil`, so only on macOS.
 */
export function readPbxproj(projectDir: string): {
  objects: PbxObjects;
  rootObject: string;
} {
  return JSON.parse(
    execFileSync(
      "plutil",
      [
        "-convert",
        "json",
        "-o",
        "-",
        join(projectDir, "Project.xcodeproj/project.pbxproj"),
      ],
      { encoding: "utf-8" },
    ),
  ) as { objects: PbxObjects; rootObject: string };
}

/** The objects of a `project.pbxproj`, by id. */
export type PbxObjects = Record<string, PbxObject>;

/** The object with `id`; fails when there is none. */
export function objectWithId(objects: PbxObjects, id: unknown): PbxObject {
  const object = objects[String(id)];
  if (!object) {
    throw new Error(`project.pbxproj has no object ${String(id)}`);
  }
  return object;
}

/** The ids in the list `value`, such as a target's `buildPhases`. */
export function idList(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

/** The ids of the objects with `isa` and, if set, `name`. */
export function idsOf(
  objects: PbxObjects,
  isa: string,
  name?: string,
): string[] {
  return Object.entries(objects)
    .filter(
      ([, object]) =>
        object.isa === isa && (name === undefined || object["name"] === name),
    )
    .map(([id]) => id);
}

/** A `sentry` command that {@link installSentryShim} put on a `PATH`. */
export type SentryShim = {
  /**
   * Environment of a process that runs `sentry`, such as a build phase: the
   * shim's directory first on the `PATH`, and the mock Sentry API's URL and
   * login token, as a wizard run gets.
   */
  env: NodeJS.ProcessEnv;
  /** Arguments of each `sentry` run so far, one run per line. */
  calls: () => string[];
};

/**
 * Put a `sentry` in `dir` that runs the CLI under test, so a build phase that
 * runs `sentry` uses it rather than downloading `sentry` from npm. It records
 * each run's arguments, so a test can check that it ran: a build phase may
 * put other directories before it on the `PATH`.
 */
export function installSentryShim(dir: string): SentryShim {
  mkdirSync(dir, { recursive: true });
  const callsPath = join(dir, "sentry-calls.log");
  writeFileSync(callsPath, "");
  const command = getCliCommand().map(shellQuote).join(" ");
  writeFileSync(
    join(dir, "sentry"),
    `#!/bin/sh\nset -eu\nprintf '%s\\n' "$*" >> ${shellQuote(callsPath)}\nexec ${command} "$@"\n`,
    { mode: 0o755 },
  );
  return {
    env: {
      ...wizardEnv(),
      PATH: [dir, process.env["PATH"]].filter(Boolean).join(delimiter),
    },
    calls: () => readFileSync(callsPath, "utf-8").split("\n").filter(Boolean),
  };
}

/**
 * The debug files with `debugId` that the mock Sentry API received, by the
 * name they were uploaded with.
 */
export async function getUploadedDebugFiles(
  debugId: string,
): Promise<string[]> {
  const url = new URL(inject("difLookupPath"), inject("sentryUrl"));
  url.searchParams.set("debug_id", debugId);
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${TEST_ARGS.LOGIN_TOKEN}` },
  });
  expect(response.status, "debug file search").toBe(200);
  const difs = (await response.json()) as { objectName: string }[];
  return difs.map((dif) => dif.objectName);
}

/**
 * Check that `flutter build web` builds the Flutter app in `projectDir`. It
 * runs `flutter pub get` first, so it also resolves the packages the wizard
 * added.
 */
export async function checkIfFlutterBuilds(projectDir: string): Promise<void> {
  const runner = new ProcessRunner("flutter", ["build", "web"], {
    cwd: projectDir,
  });
  expect(await runner.waitForStatusCode(0, { timeout: 300_000 })).toBe(true);
}

/**
 * Check that `npx tsc --noEmit` type-checks the app in `projectDir`, with
 * `args` added, such as `--types` when its tsconfig names type packages the
 * app doesn't install.
 */
export async function checkIfTypeChecks(
  projectDir: string,
  args: readonly string[] = [],
): Promise<void> {
  const runner = new ProcessRunner("npx", ["tsc", "--noEmit", ...args], {
    cwd: projectDir,
  });
  expect(await runner.waitForStatusCode(0, { timeout: 120_000 })).toBe(true);
}

/** Check that `npm run lint` succeeds. */
export async function checkIfLints(projectDir: string): Promise<void> {
  const runner = new ProcessRunner("npm", ["run", "lint"], {
    cwd: projectDir,
  });
  expect(await runner.waitForStatusCode(0, { timeout: 120_000 })).toBe(true);
}

/** Check that `npm run dev` prints `expectedOutput`. */
export async function checkIfRunsOnDevMode(
  projectDir: string,
  expectedOutput: string,
): Promise<void> {
  const runner = new ProcessRunner("npm", ["run", "dev"], { cwd: projectDir });
  try {
    expect(
      await runner.waitForOutput(expectedOutput, { timeout: 120_000 }),
    ).toBe(true);
  } finally {
    runner.kill();
  }
}

/** Check that `npm run <startCommand>` prints `expectedOutput`. */
export async function checkIfRunsOnProdMode(
  projectDir: string,
  expectedOutput: string,
  startCommand = "start",
): Promise<void> {
  const runner = new ProcessRunner("npm", ["run", startCommand], {
    cwd: projectDir,
  });
  try {
    expect(
      await runner.waitForOutput(expectedOutput, { timeout: 120_000 }),
    ).toBe(true);
  } finally {
    runner.kill();
  }
}
