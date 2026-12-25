import { createLocalRetentionBuffer } from "../../../src/commands/local/retention-buffer.js";
import { CAPTURING_OUTPUT_ENV } from "../../../src/commands/local/output-capture.js";
/**
 * Tests for the `sentry local run` command.
 *
 * Exercises the command's func() body directly to verify env var injection,
 * exit code propagation, auto-detection, --verify, --timeout, and error cases.
 */

import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { once } from "node:events";
import { get as httpGet, type IncomingMessage } from "node:http";
import { dirname, join } from "node:path";
import { text as readText } from "node:stream/consumers";
import { run } from "@stricli/core";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  CLIENT_SPOTLIGHT_PREFIXES,
  runCommand,
  shutdownServer,
  splitAppCommands,
} from "../../../src/commands/local/run.js";
import {
  parseAppCwdFlag,
  parseAppFlag,
  placeApps,
} from "../../../src/commands/local/process-names.js";
import {
  buildApp,
  DEFAULT_PORT,
  tryListen,
} from "../../../src/commands/local/server.js";
import { app } from "../../../src/app.js";
import type { SentryContext } from "../../../src/context.js";
import { openBrowser } from "../../../src/lib/browser.js";
import { readProcessCompose } from "../../../src/commands/local/process-compose.js";
import { detectAgent } from "../../../src/lib/detect-agent.js";
import { prompt } from "../../../src/lib/prompt.js";
import { canShowSelectPrompt } from "../../../src/lib/select-prompt.js";
import { logger } from "../../../src/lib/logger.js";
import { whichSync } from "../../../src/lib/which.js";
import {
  CliError,
  COMMAND_NOT_FOUND_FIELD,
  EXIT,
  PORT_HELD_BY_DAEMON_FIELD,
  PORT_IN_USE_FIELD,
  ValidationError,
  VerifyFailedError,
} from "../../../src/lib/errors.js";
import { SENTRY_CONTENT_TYPE } from "../../../src/lib/formatters/local.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn
import * as childSignals from "../../../src/lib/child-signals.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn
import * as windowsSpawn from "../../../src/lib/windows-spawn.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn
import * as appPort from "../../../src/commands/local/app-port.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn
import * as daemon from "../../../src/commands/local/daemon.js";
import { createLocalControlPlane } from "../../../src/commands/local/control-plane.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn
import * as serverModule from "../../../src/commands/local/server.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn
import * as wranglerModule from "../../../src/lib/wrangler.js";
import {
  wranglerInjectedMessage,
  wranglerSetupHint,
} from "../../../src/lib/wrangler.js";
import { TEST_TMP_DIR } from "../../constants.js";
import {
  originalFetch,
  refuseLocalHealthProbes,
  useTestConfigDir,
} from "../../helpers.js";
import type { Writer } from "../../../src/types/index.js";

/**
 * Records the env passed to the most recent `spawn` call so tests can assert
 * which variables were injected into the child process. The mock below still
 * delegates to the real `spawn`, so commands like `true` run for
 * real and exit codes propagate normally.
 */
const spawnCapture: {
  args?: readonly string[];
  child?: ChildProcess | undefined;
  detached?: boolean | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  stdio?: Parameters<typeof import("node:child_process").spawn>[2]["stdio"];
} = {};

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: (
      cmd: string,
      args: readonly string[],
      options?: Parameters<typeof actual.spawn>[2],
    ) => {
      spawnCapture.args = args;
      if (options?.env === undefined) {
        delete spawnCapture.env;
      } else {
        spawnCapture.env = options.env;
      }
      spawnCapture.stdio = options?.stdio;
      spawnCapture.detached = options?.detached;
      const child = actual.spawn(cmd, [...args], options ?? {});
      spawnCapture.child = child;
      return child;
    },
  };
});

vi.mock("../../../src/lib/prompt.js", () => ({ prompt: vi.fn() }));
vi.mock("../../../src/lib/select-prompt.js", () => ({
  canShowSelectPrompt: vi.fn(() => false),
}));
vi.mock("../../../src/lib/detect-agent.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/detect-agent.js")>();
  return { ...actual, detectAgent: vi.fn(actual.detectAgent) };
});
vi.mock("../../../src/lib/browser.js", () => ({
  openBrowser: vi.fn().mockResolvedValue(true),
}));

type RunFunc = (
  this: unknown,
  flags: {
    port?: number;
    host: string;
    verify: boolean;
    timeout: number;
    json?: boolean;
    fields?: string[];
    format?: "human" | "json";
    attributes?: boolean;
    filter?: ("error" | "transaction" | "log" | "ai")[];
    open?: boolean;
    session?: string;
    "capture-output"?: boolean;
    app?: { name: string; command: string }[];
    wait?: boolean;
  },
  ...args: string[]
) => Promise<void>;

let tmpDir: string;

refuseLocalHealthProbes();

beforeEach(async () => {
  tmpDir = await mkdtemp(join(TEST_TMP_DIR, "run-test-"));
});

afterEach(async () => {
  vi.useRealTimers();
  try {
    await rm(tmpDir, { recursive: true, force: true });
  } catch {
    // ignore cleanup errors
  }
});

/** The record the tail tests post, trimmed to `--fields type,event_id,message` */
const TAIL_RECORD = {
  type: "message",
  event_id: "event-123",
  message: "JSON tail failure",
};

function makeContext(cwd?: string) {
  return {
    stdout: { write: vi.fn<Writer["write"]>(() => true) },
    stderr: { write: vi.fn<Writer["write"]>(() => true) },
    cwd: cwd ?? tmpDir,
  };
}

/** The URL and the DSN on an app's own port. */
const APP_URL_RE = /^http:\/\/127\.0\.0\.1:\d+\/stream$/;
const APP_DSN_RE = /^http:\/\/key@127\.0\.0\.1:\d+\/stream\/0$/;

describe("sentry local run", () => {
  beforeEach(() => {
    delete spawnCapture.args;
    delete spawnCapture.env;
    spawnCapture.stdio = undefined;
    spawnCapture.child = undefined;
  });

  test.each(["human", "json"] as const)(
    "prints a credential-free viewer link only for human tails (%s)",
    async (format) => {
      const info = vi.spyOn(logger, "info").mockImplementation(() => {});
      try {
        const func = (await runCommand.loader()) as unknown as RunFunc;
        await func.call(
          makeContext(),
          { port: 0, host: "127.0.0.1", verify: false, timeout: 0, format },
          process.execPath,
          "-e",
          "process.exit(0)",
        );
        const hints = info.mock.calls
          .map((c) => String(c[0]))
          .filter((line) => line.startsWith("View events at "));
        expect(hints).toHaveLength(format === "human" ? 1 : 0);
        if (hints[0]) {
          const url = new URL(hints[0].slice("View events at ".length));
          const receiver = new URL(url.searchParams.get("url")!);
          expect(url.origin).toBe("https://local.sentry.dev");
          expect(receiver.pathname).toBe("/stream");
          expect(Number(receiver.port)).toBeGreaterThan(0);
          expect(receiver.search).toBe("");
        }
      } finally {
        info.mockRestore();
      }
    },
  );

  /** Run `argv` with no session and return the warnings it logged. */
  async function runWarnings(...argv: string[]): Promise<string[]> {
    const info = vi.spyOn(logger, "info").mockImplementation(() => {});
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    vi.stubEnv("SENTRY_DSN", "");
    try {
      const func = (await runCommand.loader()) as unknown as RunFunc;
      await func
        .call(
          makeContext(),
          { port: 0, host: "127.0.0.1", verify: false, timeout: 0 },
          ...argv,
        )
        .catch((error: unknown) => {
          warn(`(run failed: ${String(error)})`);
        });
      return warn.mock.calls.map((c) => String(c[0]));
    } finally {
      vi.unstubAllEnvs();
      info.mockRestore();
      warn.mockRestore();
    }
  }

  test("asks a Node.js app that sent nothing to check its SDK", async () => {
    const warnings = await runWarnings(
      process.execPath,
      "-e",
      "process.exit(0)",
    );
    expect(warnings.join("\n")).toContain(
      "from this run. Check that the app starts the Sentry SDK; a server sends nothing until it handles a request.",
    );
  });

  test("says nothing about telemetry when the app sent an event", async () => {
    const warnings = await runWarnings(
      process.execPath,
      "--input-type=module",
      "-e",
      `await fetch(process.env.SENTRY_SPOTLIGHT, { method: "POST", body: '{}\\n{"type":"event"}\\n{"message":"hi"}' })`,
    );
    expect(warnings.join("\n")).not.toContain(
      "Docs: https://cli.sentry.dev/commands/local/",
    );
  });

  test("leaves a crash to the exit error", async () => {
    const warnings = await runWarnings(
      process.execPath,
      "-e",
      "process.exit(3)",
    );
    expect(warnings.join("\n")).toContain("Process exited with code 3");
    expect(warnings.join("\n")).not.toContain(
      "Docs: https://cli.sentry.dev/commands/local/",
    );
  });

  test("throws ValidationError when no command and no auto-detect", async () => {
    const func = (await runCommand.loader()) as unknown as RunFunc;
    const ctx = makeContext();
    try {
      await func.call(ctx, {
        port: 0,
        host: "localhost",
        verify: false,
        timeout: 0,
      });
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as ValidationError).message).toContain(
        "No command provided and could not auto-detect",
      );
    }
  });

  test("throws ValidationError with only -- separator", async () => {
    const func = (await runCommand.loader()) as unknown as RunFunc;
    const ctx = makeContext();
    try {
      await func.call(
        ctx,
        { port: 0, host: "localhost", verify: false, timeout: 0 },
        "--",
      );
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ValidationError);
    }
  });

  test("suggests the apps in the project's folders, and starts none", async () => {
    const func = (await runCommand.loader()) as unknown as RunFunc;
    await mkdir(join(tmpDir, "web"));
    await writeFile(
      join(tmpDir, "web", "package.json"),
      JSON.stringify({ scripts: { dev: "touch started" } }),
    );
    const flags = { port: 0, host: "localhost", verify: false, timeout: 0 };
    await expect(func.call(makeContext(tmpDir), flags)).rejects.toThrow(
      "sentry local run --app web='npm run dev'",
    );
    expect(existsSync(join(tmpDir, "web", "started"))).toBe(false);

    await writeFile(
      join(tmpDir, "compose.yaml"),
      "services: { db: { image: postgres }, cache: { image: redis } }",
    );
    const error: unknown = await func
      .call(makeContext(tmpDir), flags)
      .catch((reason: unknown) => reason);
    expect(String(error)).toContain("Found web/, compose.yaml (db, cache).");
    expect(String(error)).toContain(
      "--app web='npm run dev' --app containers='docker compose up'",
    );
    // With no app to start next to it, it says how to start the file.
    await rm(join(tmpDir, "web"), { recursive: true });
    await expect(func.call(makeContext(tmpDir), flags)).rejects.toThrow(
      "  docker compose up -d\n",
    );
  });

  describe("the offer of a process-compose file", () => {
    const flags = { port: 0, host: "localhost", verify: false, timeout: 0 };
    const file = () => join(tmpDir, "process-compose.yaml");

    beforeEach(async () => {
      vi.stubEnv("CI", "");
      vi.mocked(detectAgent).mockReturnValue(undefined);
      vi.mocked(canShowSelectPrompt).mockReturnValue(true);
      vi.mocked(prompt).mockReset();
      for (const name of ["api", "web"]) {
        // oxlint-disable-next-line no-await-in-loop -- two small folders
        await mkdir(join(tmpDir, name));
        // oxlint-disable-next-line no-await-in-loop -- two small folders
        await writeFile(
          join(tmpDir, name, "package.json"),
          JSON.stringify({ scripts: { dev: "touch started" } }),
        );
      }
    });
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.mocked(detectAgent).mockReset();
      vi.mocked(canShowSelectPrompt).mockReset();
    });

    const run = async () => {
      const func = (await runCommand.loader()) as unknown as RunFunc;
      await func.call(makeContext(tmpDir), flags);
    };

    test("writes it after a yes, and starts nothing", async () => {
      // The type of the last overload, a text prompt.
      vi.mocked(prompt).mockResolvedValue(true as never);
      await run();
      expect(prompt).toHaveBeenCalledWith(
        "Write this to process-compose.yaml?",
        { type: "confirm", initial: false },
      );
      expect((await readProcessCompose(tmpDir, {}))?.processes).toMatchObject([
        { name: "api", command: "npm run dev", cwd: join(tmpDir, "api") },
        { name: "web", command: "npm run dev", cwd: join(tmpDir, "web") },
      ]);
      expect(existsSync(join(tmpDir, "web", "started"))).toBe(false);
    });

    test("includes the containers that the apps may need", async () => {
      await writeFile(
        join(tmpDir, "compose.yaml"),
        "services: { db: { image: postgres } }",
      );
      vi.mocked(prompt).mockResolvedValue(true as never);
      await run();
      expect(
        (await readProcessCompose(tmpDir, {}))?.processes.at(-1),
      ).toMatchObject({ command: "docker compose up", cwd: tmpDir });
    });

    test.each([false, Symbol("clack:cancel")])(
      "writes nothing after %s",
      async (answer) => {
        vi.mocked(prompt).mockResolvedValue(answer as never);
        await expect(run()).rejects.toThrow("--app api=");
        expect(existsSync(file())).toBe(false);
      },
    );

    test.each([
      [
        "without a terminal",
        () => vi.mocked(canShowSelectPrompt).mockReturnValue(false),
      ],
      ["in CI", () => vi.stubEnv("CI", "true")],
      [
        "for an agent",
        () => vi.mocked(detectAgent).mockReturnValue({ name: "claude" }),
      ],
      [
        "next to an override file",
        () => writeFile(join(tmpDir, "process-compose.override.yml"), ""),
      ],
      ["for one app", () => rm(join(tmpDir, "api"), { recursive: true })],
    ])("doesn't ask %s", async (_, prepare) => {
      await prepare();
      await expect(run()).rejects.toThrow("--app web=");
      expect(prompt).not.toHaveBeenCalled();
    });
  });

  test("auto-detects dev command from package.json", async () => {
    await writeFile(
      join(tmpDir, "package.json"),
      JSON.stringify({ scripts: { dev: "echo hello" } }),
    );

    const func = (await runCommand.loader()) as unknown as RunFunc;
    const ctx = makeContext();

    // No args provided — should auto-detect and run "echo hello"
    await func.call(ctx, {
      port: 0,
      host: "127.0.0.1",
      verify: false,
      timeout: 0,
    });
    // If we get here without throwing, auto-detection worked and
    // "echo hello" exited 0.
    expect(spawnCapture.env?.["SENTRY_DSN"]).toMatch(APP_DSN_RE);
  });

  test("injects SENTRY_SPOTLIGHT env var into child process", async () => {
    const func = (await runCommand.loader()) as unknown as RunFunc;
    const ctx = makeContext();

    const port = 19_876;
    await func.call(
      ctx,
      { port, host: "127.0.0.1", verify: false, timeout: 0 },
      "echo",
      "ok",
    );
  });

  test("points OpenTelemetry exporters at the receiver unless the app has an endpoint", async () => {
    const func = (await runCommand.loader()) as unknown as RunFunc;
    const envOf = async () => {
      const out = join(tmpDir, "otel-env.json");
      await func.call(
        makeContext(),
        { port: 0, host: "127.0.0.1", verify: false, timeout: 0 },
        process.execPath,
        "-e",
        `require("node:fs").writeFileSync(${JSON.stringify(out)}, JSON.stringify({ endpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT, protocol: process.env.OTEL_EXPORTER_OTLP_PROTOCOL }))`,
      );
      return JSON.parse(await readFile(out, "utf8")) as Record<string, string>;
    };

    vi.stubEnv("OTEL_EXPORTER_OTLP_PROTOCOL", undefined);
    vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", undefined);
    try {
      expect(await envOf()).toEqual({
        endpoint: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/stream$/),
        protocol: "http/protobuf",
      });
      vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", "http://collector:4317");
      expect(await envOf()).toEqual({ endpoint: "http://collector:4317" });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test("opens the development UI with the bound receiver stream", async () => {
    const openBrowserMock = vi.mocked(openBrowser);
    openBrowserMock.mockClear();
    const func = (await runCommand.loader()) as unknown as RunFunc;

    await func.call(
      makeContext(),
      {
        port: 0,
        host: "127.0.0.1",
        verify: false,
        timeout: 0,
        open: true,
      },
      "true",
    );

    expect(openBrowserMock).toHaveBeenCalledWith(
      expect.stringMatching(
        /^http:\/\/localhost:5173\/\?url=http%3A%2F%2F127\.0\.0\.1%3A\d+%2Fstream$/,
      ),
    );
  });

  test("rejects --open with --verify before starting a receiver", async () => {
    const func = (await runCommand.loader()) as unknown as RunFunc;

    await expect(
      func.call(
        makeContext(),
        {
          port: 0,
          host: "localhost",
          verify: true,
          timeout: 0,
          open: true,
        },
        "true",
      ),
    ).rejects.toMatchObject({
      field: "open",
      message: "--open cannot be used with --verify.",
    });
  });

  test.each([
    { flags: { verify: true }, field: "detach" },
    { flags: { "capture-output": false }, field: "detach" },
    { flags: { host: "0.0.0.0" }, field: "host" },
  ])("--wait rejects $flags", async ({ flags, field }) => {
    const func = (await runCommand.loader()) as unknown as RunFunc;
    await expect(
      func.call(
        makeContext(),
        {
          host: "localhost",
          verify: false,
          timeout: 0,
          filter: [],
          format: "human",
          "capture-output": true,
          wait: true,
          ...flags,
        },
        "true",
      ),
    ).rejects.toMatchObject({ field });
  });

  test("rejects a non-loopback --open host before starting a receiver", async () => {
    const func = (await runCommand.loader()) as unknown as RunFunc;

    await expect(
      func.call(
        makeContext(),
        {
          port: 0,
          host: "0.0.0.0",
          verify: false,
          timeout: 0,
          open: true,
        },
        "true",
      ),
    ).rejects.toMatchObject({
      field: "host.not_loopback",
      message:
        "--open requires a loopback --host (localhost, 127.0.0.1, or ::1).",
    });
  });

  test("rejects --session with a non-loopback --host before starting the daemon (CLI-5CY)", async () => {
    const func = (await runCommand.loader()) as unknown as RunFunc;

    await expect(
      func.call(
        makeContext(),
        {
          port: 0,
          host: "0.0.0.0",
          verify: false,
          timeout: 0,
          session: "web",
        },
        "true",
      ),
    ).rejects.toMatchObject({
      field: "host.not_loopback",
      message: expect.stringContaining("--session requires a loopback --host"),
    });
  });

  test("injects SENTRY_SPOTLIGHT as a Wrangler Worker binding", async () => {
    await writeFile(join(tmpDir, "wrangler.jsonc"), "{}");
    const fakeWrangler = join(tmpDir, "wrangler");
    await writeFile(fakeWrangler, "#!/bin/sh\nexit 0\n");
    await chmod(fakeWrangler, 0o755);

    const info = vi.spyOn(logger, "info").mockImplementation(() => {});
    try {
      const func = (await runCommand.loader()) as unknown as RunFunc;
      await func.call(
        makeContext(),
        { port: 0, host: "127.0.0.1", verify: false, timeout: 0 },
        fakeWrangler,
        "dev",
      );
      // The binding alone captures nothing with @sentry/cloudflare, so the
      // notice must name the Worker setup that does.
      expect(info.mock.calls.map((c) => String(c[0]))).toContainEqual(
        expect.stringContaining("tunnel: env.SENTRY_SPOTLIGHT"),
      );
    } finally {
      info.mockRestore();
    }

    expect(spawnCapture.args).toEqual([
      "dev",
      "--var",
      expect.stringMatching(
        /^SENTRY_SPOTLIGHT:http:\/\/127\.0\.0\.1:\d+\/stream$/,
      ),
    ]);
  });

  test("names the session in the Starting line and the viewer link", async () => {
    await writeFile(join(tmpDir, "wrangler.jsonc"), "{}");
    const fakeWrangler = join(tmpDir, "wrangler");
    await writeFile(fakeWrangler, "#!/bin/sh\nexit 0\n");
    await chmod(fakeWrangler, 0o755);
    const base = "http://127.0.0.1:1/stream/session-1";
    const create = vi
      .spyOn(daemon, "createLocalDaemonSession")
      .mockResolvedValue({
        cwd: tmpDir,
        id: "session-1",
        label: "web",
        ingestUrl: base,
        streamUrl: base,
      });
    const release = vi
      .spyOn(daemon, "releaseLocalDaemonSession")
      .mockResolvedValue(undefined);
    const info = vi.spyOn(logger, "info").mockImplementation(() => {});
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const func = (await runCommand.loader()) as unknown as RunFunc;
      await func.call(
        makeContext(),
        {
          port: 0,
          host: "127.0.0.1",
          verify: false,
          timeout: 0,
          session: "web",
        },
        fakeWrangler,
        "dev",
      );
      const logged = [...info.mock.calls, ...warn.mock.calls]
        .map((c) => String(c[0]))
        .join("\n");
      expect(logged).toMatch(
        /Starting: .*SENTRY_SPOTLIGHT:http:\/\/127\.0\.0\.1:\d+\/stream/,
      );
      // The viewer link names this run's session so it opens that one.
      const hint = logged.match(/View events at (\S+)/)?.[1];
      expect(hint).toBeTruthy();
      const viewer = new URL(hint!);
      expect(viewer.searchParams.get("url")).toBe("http://127.0.0.1:1/stream");
      expect(viewer.searchParams.get("session")).toBe("session-1");
      expect(spawnCapture.args).toContain(
        `SENTRY_SPOTLIGHT:${spawnCapture.env?.["SENTRY_SPOTLIGHT"]}`,
      );
    } finally {
      create.mockRestore();
      release.mockRestore();
      info.mockRestore();
      warn.mockRestore();
    }
  });

  describe("with --session", () => {
    const base = "http://127.0.0.1:1/stream/session-1";
    const dsn = `http://key@127.0.0.1:1/stream/session-1/0`;
    let originalDsn: string | undefined;

    beforeEach(() => {
      originalDsn = process.env["SENTRY_DSN"];
      delete process.env["SENTRY_DSN"];
    });

    afterEach(() => {
      if (originalDsn === undefined) delete process.env["SENTRY_DSN"];
      else process.env["SENTRY_DSN"] = originalDsn;
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    });

    /** Run `args` with a mocked daemon session; returns the daemon spies. */
    async function runInSession(
      args: string[],
      reused = false,
      flags: Record<string, unknown> = {},
      processUrls = false,
    ) {
      const create = vi
        .spyOn(daemon, "createLocalDaemonSession")
        .mockResolvedValue({
          cwd: tmpDir,
          id: "session-1",
          label: "web",
          ingestUrl: base,
          streamUrl: base,
          dsn,
          reused,
          leaseId: "lease-1",
          processUrls,
        });
      const release = vi
        .spyOn(daemon, "releaseLocalDaemonSession")
        .mockResolvedValue(undefined);
      const info = vi.spyOn(logger, "info").mockImplementation(() => {});
      const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
      const func = (await runCommand.loader()) as unknown as RunFunc;
      const result = func.call(
        makeContext(),
        {
          host: "127.0.0.1",
          verify: false,
          timeout: 0,
          session: "web",
          ...flags,
        },
        ...args,
      );
      const warnings = () => warn.mock.calls.map((c) => String(c[0]));
      return { create, release, info, warnings, result };
    }

    /** The session the mocked daemon hands out, as release receives it. */
    const session = expect.objectContaining({
      id: "session-1",
      leaseId: "lease-1",
    });

    async function fakeProgram(name: string): Promise<string> {
      const path = join(tmpDir, name);
      await writeFile(path, "#!/bin/sh\nexit 0\n");
      await chmod(path, 0o755);
      return path;
    }

    test("joins the open session with that name and releases it on exit", async () => {
      const { create, release, info, result } = await runInSession(
        [process.execPath, "-e", ""],
        true,
      );
      await result;
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({ label: "web", reuse: true }),
      );
      expect(release).toHaveBeenCalledWith(session, {
        discardIfEmpty: false,
      });
      expect(info.mock.calls.map((c) => String(c[0]))).toContainEqual(
        expect.stringContaining("Joining open session"),
      );
    });

    test.each([
      [{}, undefined],
      [{ port: 9100 }, 9100],
    ])(
      "passes the daemon only a port the user chose (flags %o)",
      async (flags, port) => {
        const { create, result } = await runInSession(
          [process.execPath, "-e", ""],
          false,
          flags,
        );
        await result;
        // Without a port, the daemon may move off a held 8969.
        expect(create.mock.calls[0]?.[0].port).toBe(port);
      },
    );

    test("sends its events to a server that already runs on the port too", async () => {
      const probe = vi
        .spyOn(serverModule, "probeLocalHealth")
        .mockResolvedValue("receiver");
      const start = vi.spyOn(appPort, "startAppPort");
      try {
        const { info, result } = await runInSession(
          [process.execPath, "-e", ""],
          false,
          { session: undefined },
        );
        await result;
        const other = `http://127.0.0.1:${DEFAULT_PORT}`;
        const messages = info.mock.calls.map((c) => String(c[0]));
        expect(messages).toContainEqual(expect.stringContaining(other));
        // The session, then the copy.
        expect(start.mock.calls[0]?.[0]).toContain(base);
        expect(start.mock.calls[0]?.[2]?.copyTo).toBe(`${other}/stream`);
      } finally {
        probe.mockRestore();
        start.mockRestore();
      }
    });

    test("points both variables at the app's own port", async () => {
      const { result } = await runInSession([await fakeProgram("server")]);
      await result;
      expect(spawnCapture.env?.["SENTRY_DSN"]).toMatch(APP_DSN_RE);
      expect(spawnCapture.env?.["SENTRY_SPOTLIGHT"]).toMatch(APP_URL_RE);
      // Bundlers inline this one, so it stays the same in every run.
      expect(spawnCapture.env?.["VITE_SENTRY_SPOTLIGHT"]).toBe(base);
    });

    test("sets no DSN when SDKs would reach it through a proxy", async () => {
      vi.stubEnv("http_proxy", "http://proxy.invalid:3128");
      try {
        const { result } = await runInSession([process.execPath, "-e", ""]);
        await result;
        expect(spawnCapture.env?.["SENTRY_DSN"]).toBeUndefined();
      } finally {
        vi.unstubAllEnvs();
      }
    });

    test("sets no DSN over a framework-prefixed one", async () => {
      vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "https://k@example.invalid/1");
      try {
        const { result } = await runInSession([process.execPath, "-e", ""]);
        await result;
        expect(spawnCapture.env?.["SENTRY_DSN"]).toBeUndefined();
      } finally {
        vi.unstubAllEnvs();
      }
    });

    test("keeps a SENTRY_DSN the user set", async () => {
      process.env["SENTRY_DSN"] = "https://public@example.invalid/1";
      const { result } = await runInSession([await fakeProgram("cargo")]);
      await result;
      expect(spawnCapture.env?.["SENTRY_DSN"]).toBe(
        "https://public@example.invalid/1",
      );
    });

    test("gives the session back when setup fails before the app starts", async () => {
      vi.spyOn(
        wranglerModule,
        "injectWranglerSpotlightBinding",
      ).mockRejectedValue(new Error("unreadable package.json"));
      const { release, result } = await runInSession([
        process.execPath,
        "-e",
        "",
      ]);
      await expect(result).rejects.toThrow("unreadable package.json");
      expect(release).toHaveBeenCalledWith(session, {
        discardIfEmpty: true,
      });
    });

    test("notes that --max-envelopes leaves a joined session's limit alone", async () => {
      const { result, warnings } = await runInSession(
        [process.execPath, "-e", ""],
        true,
        { "max-envelopes": 50 },
      );
      await result;
      expect(warnings()).toContainEqual(
        expect.stringContaining("--max-envelopes doesn't change"),
      );
    });

    test.each([".env", "packages/api/.env"])(
      "replaces the SENTRY_DSN of %s and says so",
      async (file) => {
        const path = join(tmpDir, file);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, "SENTRY_DSN=https://k@example.invalid/1\n");
        const { result, warnings } = await runInSession([
          process.execPath,
          "-e",
          "",
        ]);
        await result;
        expect(spawnCapture.env?.["SENTRY_DSN"]).toMatch(APP_DSN_RE);
        expect(warnings()).toContainEqual(
          expect.stringContaining(`Found a DSN in ${join(file)}.`),
        );
      },
    );

    test("replaces the DSN of a run it is nested in, not one the user set", async () => {
      vi.stubEnv("SENTRY_SPOTLIGHT", "http://127.0.0.1:9/stream");
      vi.stubEnv("SENTRY_DSN", "http://key@127.0.0.1:9/stream/0");
      await (
        await runInSession([process.execPath, "-e", ""])
      ).result;
      expect(spawnCapture.env?.["SENTRY_DSN"]).toMatch(APP_DSN_RE);
      expect(spawnCapture.env?.["SENTRY_DSN"]).not.toContain(":9/");
    });

    test("a process-compose file's dotenv DSN loses to the session's", async () => {
      vi.stubEnv("SENTRY_DSN", undefined);
      await writeFile(
        join(tmpDir, "api.env"),
        "SENTRY_DSN=https://k@example.invalid/1\n",
      );
      const runWith = async (field: string) => {
        await writeFile(
          join(tmpDir, "process-compose.yaml"),
          `processes: {api: {command: go version, ${field}}}`,
        );
        const { result, warnings } = await runInSession([]);
        // Only the env it gets matters, so it may fail where Go is missing.
        await result.catch(() => undefined);
        return { dsn: spawnCapture.env?.["SENTRY_DSN"], warnings: warnings() };
      };
      const fromFile = await runWith("env_file: api.env");
      expect(fromFile.dsn).toMatch(APP_DSN_RE);
      expect(fromFile.warnings).toContainEqual(
        expect.stringContaining("Found a DSN in api.env."),
      );
      // A placeholder that is no valid DSN must not keep the run's DSN out.
      await writeFile(join(tmpDir, "api.env"), "SENTRY_DSN=<your-dsn>\n");
      expect((await runWith("env_file: api.env")).dsn).toMatch(APP_DSN_RE);
      // One in the file's own `environment` is the user's choice.
      const own = await runWith(
        'environment: ["SENTRY_DSN=https://k@example.invalid/2"]',
      );
      expect(own.dsn).toBe("https://k@example.invalid/2");
    });

    test("keeps the start error when the session cannot be released", async () => {
      const { release, result } = await runInSession([
        join(tmpDir, "missing-program"),
      ]);
      release.mockRejectedValue(new Error("daemon went away"));
      await expect(result).rejects.toBeInstanceOf(CliError);
    });

    describe("and named processes", () => {
      /**
       * Take the run's process reports and its session stream, as the
       * daemon would; returns the reports and a way to send a restart.
       */
      function fakeDaemonProcesses() {
        const reports: unknown[][] = [];
        vi.spyOn(daemon, "reportLocalDaemonProcesses").mockImplementation(
          (_session, processes) => {
            reports.push([...processes]);
            return Promise.resolve("reported");
          },
        );
        const stream: { restart?: (name: string) => void } = {};
        vi.spyOn(serverModule, "consumeSSE").mockImplementation(
          async ({ onProcessCommand, signal }) => {
            stream.restart = (name) =>
              onProcessCommand?.({ action: "restart", name });
            await new Promise((resolve) =>
              signal.addEventListener("abort", resolve, { once: true }),
            );
          },
        );
        return { reports, stream };
      }

      test.skipIf(process.platform === "win32")(
        "sends each process to its own URL, restarts one without ending the run, and keeps going when it exits",
        async () => {
          vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", undefined);
          const { reports, stream } = fakeDaemonProcesses();
          const starts = join(tmpDir, "api-starts");
          const api = join(tmpDir, "api.cjs");
          // The first start keeps running; the restarted one exits with 5.
          await writeFile(
            api,
            `const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(starts)}, process.env.SENTRY_SPOTLIGHT + " " + process.env.OTEL_EXPORTER_OTLP_ENDPOINT + "\\n");
if (fs.readFileSync(${JSON.stringify(starts)}, "utf8").split("\\n").length > 2) setTimeout(() => process.exit(5), 100);
else setInterval(() => {}, 1000);
`,
          );
          const { result } = await runInSession(
            [],
            false,
            {
              app: [
                parseAppFlag(`api="${process.execPath}" "${api}"`),
                parseAppFlag(
                  `web="${process.execPath}" -e "setTimeout(() => process.exit(7), 4000)"`,
                ),
              ],
            },
            true,
          );
          const lines = (count: number) =>
            vi.waitFor(
              async () => {
                const started = existsSync(starts)
                  ? (await readFile(starts, "utf8")).split("\n").filter(Boolean)
                  : [];
                expect(started).toHaveLength(count);
                return started;
              },
              { timeout: 5000 },
            );
          // SDKs and OpenTelemetry exporters get the same URL.
          const [spotlight, otlp] = (await lines(1))[0]?.split(" ") ?? [];
          expect(spotlight).toMatch(APP_URL_RE);
          expect(otlp).toBe(spotlight);
          stream.restart?.("api");
          await lines(2);
          // The restarted api exits with 5, but the run ends only with web.
          await expect(result).rejects.toMatchObject({ exitCode: 7 });
          const apiReports = reports.map((report) =>
            report.find((p) => (p as { name: string }).name === "api"),
          );
          expect(apiReports).toContainEqual(
            expect.objectContaining({
              state: "exited",
              restarts: 1,
              exitCode: 5,
            }),
          );
        },
        20_000,
      );

      test.each([
        [true, `${base}/process/api`],
        [false, base],
      ])(
        "sends captured output where the app sends (daemon takes process URLs: %s)",
        async (processUrls, url) => {
          fakeDaemonProcesses();
          const posted: string[] = [];
          vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
            const requested =
              input instanceof Request ? input.url : input.toString();
            if (!requested.endsWith("/health")) posted.push(requested);
            return Promise.resolve(new Response(null, { status: 200 }));
          });
          const { result } = await runInSession(
            [],
            false,
            {
              "capture-output": true,
              app: [
                parseAppFlag(
                  `api="${process.execPath}" -e "console.log('api up')"`,
                ),
              ],
            },
            processUrls,
          );
          await result;
          expect(new Set(posted)).toEqual(new Set([url]));
        },
      );

      test.skipIf(process.platform === "win32")(
        "does not start a process again when --timeout stops the run while it restarts",
        async () => {
          const { stream } = fakeDaemonProcesses();
          const starts = join(tmpDir, "slow-starts");
          const api = join(tmpDir, "slow.cjs");
          // It takes 2 s to stop, so the 1 s --timeout lands mid-restart.
          await writeFile(
            api,
            `require("node:fs").appendFileSync(${JSON.stringify(starts)}, "start\\n");
process.on("SIGTERM", () => setTimeout(() => process.exit(0), 2000));
setInterval(() => {}, 1000);
`,
          );
          const { result } = await runInSession([], false, {
            timeout: 1,
            app: [parseAppFlag(`api="${process.execPath}" "${api}"`)],
          });
          await vi.waitFor(() => expect(existsSync(starts)).toBe(true), {
            timeout: 5000,
          });
          stream.restart?.("api");
          await result.catch(() => undefined);
          expect(await readFile(starts, "utf8")).toBe("start\n");
        },
        20_000,
      );

      test.skipIf(process.platform === "win32")(
        "a process that restarts is not ready for the ones that depend on it",
        async () => {
          const { stream } = fakeDaemonProcesses();
          // It takes a while to stop, and setup is done within that time.
          await writeFile(
            join(tmpDir, "api.cjs"),
            `const fs = require("node:fs");
const again = fs.existsSync("stopping");
fs.appendFileSync("order.log", "api up\\n");
process.on("SIGTERM", () => {
  fs.writeFileSync("stopping", "");
  setTimeout(() => { fs.appendFileSync("order.log", "api down\\n"); fs.rmSync("up"); process.exit(0); }, 1500);
});
fs.writeFileSync("up", "");
setTimeout(() => process.exit(0), again ? 3000 : 15000);
`,
          );
          await writeFile(
            join(tmpDir, "setup.cjs"),
            `setInterval(() => { if (require("node:fs").existsSync("stopping")) process.exit(0); }, 50);\n`,
          );
          await writeFile(
            join(tmpDir, "process-compose.yaml"),
            `
processes:
  api:
    command: '"${process.execPath}" api.cjs'
    readiness_probe: {exec: {command: test -f up}, period_seconds: 1}
  setup: {command: '"${process.execPath}" setup.cjs'}
  web:
    command: echo web >> order.log
    depends_on:
      api: {condition: process_healthy}
      setup: {condition: process_completed_successfully}
`,
          );
          const { info, result } = await runInSession([]);
          await vi.waitFor(
            () => expect(info.mock.calls.join("\n")).toMatch(/api\S* is ready/),
            { timeout: 5000 },
          );
          stream.restart?.("api");
          await result;
          expect(
            (await readFile(join(tmpDir, "order.log"), "utf8"))
              .trim()
              .split("\n"),
          ).toEqual(["api up", "api down", "api up", "web"]);
        },
        20_000,
      );
    });

    describe("and --verify", () => {
      const traceId = "4c79f60c11214eb38604f4ae0781bfb2";

      /** A transaction envelope with a root span and optional child spans. */
      function transaction(
        sdk: string,
        name: string,
        root: { span_id: string; parent_span_id?: string },
        spans: Record<string, unknown>[] = [],
      ) {
        return [
          { sdk: { name: sdk } },
          [
            [
              { type: "transaction" },
              {
                transaction: name,
                contexts: { trace: { trace_id: traceId, ...root } },
                spans: spans.map((span) => ({ trace_id: traceId, ...span })),
              },
            ],
          ],
        ] as const;
      }

      const browser = transaction(
        "sentry.javascript.react",
        "/checkout",
        { span_id: "a39103452fcf4abc" },
        [
          {
            span_id: "b2c3d4e5f6a7b8c9",
            parent_span_id: "a39103452fcf4abc",
            description: "GET http://localhost:8000/api/cart",
          },
        ],
      );

      /** Have the session stream send `envelopes` after `delayMs`. */
      function streamEnvelopes(
        envelopes: readonly (readonly unknown[])[],
        delayMs = 0,
      ) {
        vi.spyOn(serverModule, "consumeSSE").mockImplementation(
          async ({ onEnvelope, signal }) => {
            await new Promise((resolve) => setTimeout(resolve, delayMs));
            for (const envelope of envelopes) {
              onEnvelope?.(envelope as never);
            }
            await new Promise((resolve) =>
              signal.addEventListener("abort", resolve, { once: true }),
            );
          },
        );
      }

      const longRunningApp = [
        process.execPath,
        "-e",
        "setInterval(() => {}, 1000)",
      ];

      test("passes once a service continues another's trace, and stops the app", async () => {
        streamEnvelopes(
          [
            browser,
            transaction("sentry.python", "GET /api/cart", {
              span_id: "c3d4e5f6a7b8c9d0",
              parent_span_id: "b2c3d4e5f6a7b8c9",
            }),
          ],
          200,
        );
        const { info, release, result } = await runInSession(
          longRunningApp,
          false,
          { verify: true, timeout: 20 },
        );
        await result;
        expect(spawnCapture.child?.signalCode).toBe("SIGTERM");
        expect(info.mock.calls.map((c) => String(c[0]))).toContainEqual(
          "Setup verified — trace 4c79f60c links GET http://localhost:8000/api/cart (sentry.javascript.react) to GET /api/cart (sentry.python)",
        );
        expect(release).toHaveBeenCalledWith(session, {
          discardIfEmpty: false,
        });
      });

      test("fails when traces arrive but none crosses two services", async () => {
        streamEnvelopes([
          browser,
          transaction("sentry.python", "GET /api/cart", {
            span_id: "c3d4e5f6a7b8c9d0",
          }),
        ]);
        const { result } = await runInSession(longRunningApp, false, {
          verify: true,
          timeout: 1,
        });
        await expect(result).rejects.toThrow(VerifyFailedError);
        await expect(result).rejects.toThrow(
          "Verification timed out after 1s: spans from 1 trace arrived in session web, but no service continued another's trace",
        );
      });

      test("names the missing caller when a parent span never arrives", async () => {
        streamEnvelopes([
          transaction("sentry.python", "GET /api/cart", {
            span_id: "c3d4e5f6a7b8c9d0",
            parent_span_id: "b2c3d4e5f6a7b8c9",
          }),
        ]);
        const { result } = await runInSession(longRunningApp, false, {
          verify: true,
          timeout: 1,
        });
        await expect(result).rejects.toThrow(
          "a segment continues a trace whose parent span never arrived",
        );
      });

      test("fails when the app exits before any trace arrives", async () => {
        streamEnvelopes([]);
        const { result } = await runInSession(
          [process.execPath, "-e", ""],
          false,
          { verify: true },
        );
        await expect(result).rejects.toThrow(
          "Process exited before a trace linked two services: no spans arrived in session web",
        );
      });

      test("names the session that several apps got without --session", async () => {
        streamEnvelopes([]);
        const { result } = await runInSession([], false, {
          verify: true,
          session: undefined,
          app: ["web", "api"].map((name) =>
            parseAppFlag(`${name}="${process.execPath}" -e ""`),
          ),
        });
        await expect(result).rejects.toThrow(
          "no spans arrived in session web. Turn on tracing in each service, run any others with --session web, and",
        );
      });
    });

    test("discards the empty session when the app cannot start", async () => {
      const { release, result } = await runInSession([
        join(tmpDir, "missing-program"),
      ]);
      await expect(result).rejects.toBeInstanceOf(CliError);
      expect(release).toHaveBeenCalledWith(session, {
        discardIfEmpty: true,
      });
    });
  });

  test("--verify visits the page an app prints, so it sends something", async () => {
    const app = `
      const http = require("node:http");
      const server = http.createServer(async (request, response) => {
        const body = '{}\\n{"type":"event"}\\n{"message":"hi"}';
        const headers = { "content-type": "application/x-sentry-envelope" };
        await fetch(process.env.SENTRY_SPOTLIGHT, { method: "POST", headers, body });
        response.end();
      });
      server.listen(0, "127.0.0.1", () =>
        console.log("On http://127.0.0.1:" + server.address().port));
    `;
    const info = vi.spyOn(logger, "info").mockImplementation(() => {});
    // The preload rejects a real fetch.
    const fetched = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url) => {
        const [response] = (await once(httpGet(url as URL), "response")) as [
          IncomingMessage,
        ];
        return new Response(await readText(response));
      });
    try {
      const func = (await runCommand.loader()) as unknown as RunFunc;
      await func.call(
        makeContext(),
        {
          port: 0,
          host: "127.0.0.1",
          verify: true,
          timeout: 20,
          "capture-output": true,
        },
        process.execPath,
        "-e",
        app,
      );
      const messages = info.mock.calls.map(String).join("\n");
      expect(messages).toMatch(/Requesting http:.*so your app sends something/);
      expect(messages).toContain("Setup verified");
    } finally {
      fetched.mockRestore();
      info.mockRestore();
    }
  }, 30_000);

  test("prints the Worker setup hint in --verify mode too", async () => {
    await writeFile(join(tmpDir, "wrangler.jsonc"), "{}");
    const fakeWrangler = join(tmpDir, "wrangler");
    await writeFile(fakeWrangler, "#!/bin/sh\nexit 0\n");
    await chmod(fakeWrangler, 0o755);

    const info = vi.spyOn(logger, "info").mockImplementation(() => {});
    try {
      const func = (await runCommand.loader()) as unknown as RunFunc;
      // The fake Worker exits without sending, so verification fails.
      await expect(
        func.call(
          makeContext(),
          { port: 0, host: "127.0.0.1", verify: true, timeout: 0 },
          fakeWrangler,
          "dev",
        ),
      ).rejects.toBeInstanceOf(VerifyFailedError);
      expect(info.mock.calls.map((c) => String(c[0]))).toContainEqual(
        wranglerInjectedMessage(),
      );
    } finally {
      info.mockRestore();
    }
  });

  test("preserves existing SENTRY_TRACES_SAMPLE_RATE", async () => {
    const originalRate = process.env["SENTRY_TRACES_SAMPLE_RATE"];
    process.env["SENTRY_TRACES_SAMPLE_RATE"] = "0.5";
    try {
      const func = (await runCommand.loader()) as unknown as RunFunc;
      const ctx = makeContext();
      // The child process should get 0.5, not 1
      // We verify this indirectly — if it doesn't throw, the env was set
      await func.call(
        ctx,
        { port: 19_878, host: "127.0.0.1", verify: false, timeout: 0 },
        "printenv",
        "SENTRY_TRACES_SAMPLE_RATE",
      );
    } finally {
      if (originalRate === undefined) {
        delete process.env["SENTRY_TRACES_SAMPLE_RATE"];
      } else {
        process.env["SENTRY_TRACES_SAMPLE_RATE"] = originalRate;
      }
    }
  });

  test("propagates non-zero exit code as CliError", async () => {
    const func = (await runCommand.loader()) as unknown as RunFunc;
    const ctx = makeContext();

    const port = 19_877;
    try {
      await func.call(
        ctx,
        { port, host: "127.0.0.1", verify: false, timeout: 0 },
        "false",
      );
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(CliError);
      expect((err as CliError).message).toContain("exited with code");
    }
  });

  test("reports a child killed by a signal with its name and 128+N", async () => {
    const func = (await runCommand.loader()) as unknown as RunFunc;
    const error = await func
      .call(
        makeContext(),
        { port: 0, host: "127.0.0.1", verify: false, timeout: 0 },
        "sh",
        "-c",
        "kill -KILL $$",
      )
      .catch((err: unknown) => err);
    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).message).toBe(
      "Process exited with code 137 (killed by SIGKILL)",
    );
    expect((error as CliError).exitCode).toBe(137);
  });

  describe("on SIGINT or SIGTERM", () => {
    /**
     * A child that counts the SIGINTs it gets in `count`, and exits 0 half a
     * second after the first one so a duplicate still has time to arrive.
     */
    async function countingChild(): Promise<{ script: string; count: string }> {
      const count = join(tmpDir, "sigint-count");
      const script = join(tmpDir, "count-sigint.cjs");
      await writeFile(
        script,
        `const fs = require("node:fs");
let n = 0;
process.on("SIGINT", () => {
  fs.writeFileSync(${JSON.stringify(count)}, String(++n));
  if (n === 1) setTimeout(() => process.exit(0), 500);
});
// Last, as it tells the test that a signal can come.
fs.writeFileSync(${JSON.stringify(count)}, "0");
setInterval(() => {}, 1000);
`,
      );
      return { script, count };
    }

    /**
     * Catch the SIGINT/SIGTERM handlers `run` installs, so a test can call
     * them. Emitting the real event would also run the test preload's own
     * handler, which exits the worker.
     */
    function captureSignalHandlers() {
      const handlers = new Map<string | symbol, () => void>();
      const on = process.on.bind(process);
      const spy = vi
        .spyOn(process, "on")
        .mockImplementation((event, listener) => {
          if (event === "SIGINT" || event === "SIGTERM" || event === "SIGHUP") {
            handlers.set(event, listener as () => void);
            return process;
          }
          return on(event, listener);
        });
      return {
        send(signal: "SIGINT" | "SIGTERM" | "SIGHUP") {
          const handler = handlers.get(signal);
          if (!handler) {
            throw new Error(`run installed no ${signal} handler`);
          }
          handler();
        },
        restore: () => spy.mockRestore(),
      };
    }

    let signals: ReturnType<typeof captureSignalHandlers>;
    beforeEach(() => {
      signals = captureSignalHandlers();
    });
    afterEach(() => {
      signals.restore();
    });

    /** Wait until the spawned child is running, then return its pid. */
    async function childPid(count: string): Promise<number> {
      await vi.waitFor(async () => {
        await readFile(count, "utf8");
      });
      const pid = spawnCapture.child?.pid;
      if (pid === undefined) {
        throw new Error("child not spawned");
      }
      return pid;
    }

    test("forwards a SIGINT sent only to the CLI, once, and exits quietly", async () => {
      const { script, count } = await countingChild();
      const ctx = { ...makeContext(), process: { exitCode: undefined } };
      const func = (await runCommand.loader()) as unknown as RunFunc;
      const run = func.call(
        ctx,
        { port: 0, host: "127.0.0.1", verify: false, timeout: 0 },
        process.execPath,
        script,
      );
      await childPid(count);
      signals.send("SIGINT");
      await expect(run).resolves.toBeUndefined();
      expect(await readFile(count, "utf8")).toBe("1");
      expect(ctx.process.exitCode).toBeUndefined();
    });

    test("does not resend a Ctrl-C the terminal already sent to the child", async () => {
      const { script, count } = await countingChild();
      const foreground = vi
        .spyOn(childSignals, "terminalSignalsProcess")
        .mockReturnValue(true);
      // In a terminal the app shares the CLI's foreground group.
      const ownGroup = vi
        .spyOn(childSignals, "startsOwnProcessGroup")
        .mockReturnValue(false);
      try {
        const func = (await runCommand.loader()) as unknown as RunFunc;
        const run = func.call(
          { ...makeContext(), process: { exitCode: undefined } },
          { port: 0, host: "127.0.0.1", verify: false, timeout: 0 },
          process.execPath,
          script,
        );
        const pid = await childPid(count);
        // What the terminal does on Ctrl-C: signal the whole foreground
        // group, which holds both the CLI and the child.
        process.kill(pid, "SIGINT");
        signals.send("SIGINT");
        await expect(run).resolves.toBeUndefined();
        expect(await readFile(count, "utf8")).toBe("1");
        expect(spawnCapture.detached).toBe(false);
      } finally {
        foreground.mockRestore();
        ownGroup.mockRestore();
      }
    });

    test("passes on a second SIGINT even when the terminal sent the first", async () => {
      const { script, count } = await countingChild();
      const foreground = vi
        .spyOn(childSignals, "terminalSignalsProcess")
        .mockReturnValue(true);
      // In a terminal the app shares the CLI's foreground group.
      const ownGroup = vi
        .spyOn(childSignals, "startsOwnProcessGroup")
        .mockReturnValue(false);
      try {
        const func = (await runCommand.loader()) as unknown as RunFunc;
        const run = func.call(
          { ...makeContext(), process: { exitCode: undefined } },
          { port: 0, host: "127.0.0.1", verify: false, timeout: 0 },
          process.execPath,
          script,
        );
        await childPid(count);
        // Neither SIGINT came through the terminal, so only the second one
        // reaches the child.
        signals.send("SIGINT");
        signals.send("SIGINT");
        await expect(run).resolves.toBeUndefined();
        expect(await readFile(count, "utf8")).toBe("1");
        expect(foreground).toHaveBeenCalledTimes(1);
      } finally {
        foreground.mockRestore();
        ownGroup.mockRestore();
      }
    });

    test.each([
      ["SIGINT", 130],
      ["SIGTERM", 143],
    ] as const)(
      "exits %s's code without an error when the child dies from it",
      async (signal, code) => {
        const ctx = { ...makeContext(), process: { exitCode: undefined } };
        const func = (await runCommand.loader()) as unknown as RunFunc;
        const ready = join(tmpDir, "ready");
        const run = func.call(
          ctx,
          { port: 0, host: "127.0.0.1", verify: false, timeout: 0 },
          process.execPath,
          "-e",
          `require("node:fs").writeFileSync(${JSON.stringify(ready)}, "");setInterval(() => {}, 1000);`,
        );
        await vi.waitFor(async () => {
          await readFile(ready, "utf8");
        });
        signals.send(signal);
        await expect(run).resolves.toBeUndefined();
        expect(ctx.process.exitCode).toBe(code);
      },
    );

    test("keeps the app's exit code when --timeout fires during a Ctrl-C shutdown", async () => {
      const ctx = { ...makeContext(), process: { exitCode: undefined } };
      const func = (await runCommand.loader()) as unknown as RunFunc;
      const ready = join(tmpDir, "ready");
      // Takes 300ms of real time to shut down after SIGINT, several seconds on
      // the fake clock, so --timeout 1 fires meanwhile.
      useFakeClock();
      const run = func.call(
        ctx,
        { port: 0, host: "127.0.0.1", verify: false, timeout: 1 },
        process.execPath,
        "-e",
        // The ready file path comes in as an argument, not inside the code.
        'process.on("SIGINT", () => setTimeout(() => process.exit(0), 300));require("node:fs").writeFileSync(process.argv[1], "");setInterval(() => {}, 1000);',
        ready,
      );
      await waitForFile(ready);
      signals.send("SIGINT");
      await expect(fastForward(run)).resolves.toBeUndefined();
      expect(ctx.process.exitCode).toBeUndefined();
    }, 20_000);

    describe("with an app behind a wrapper that ignores SIGINT", () => {
      /**
       * Like `go run`: ignores SIGINT, dies from SIGTERM without passing it
       * on, and starts the real app as its own child. The app writes its pid
       * to `appPidFile` and runs until a signal stops it, or exits by itself
       * after 20s so a failing test leaves nothing behind.
       */
      async function wrappedApp(): Promise<{
        wrapper: string;
        appPidFile: string;
      }> {
        const appPidFile = join(tmpDir, "app-pid");
        const app = join(tmpDir, "app.cjs");
        const wrapper = join(tmpDir, "go-run.cjs");
        await writeFile(
          app,
          `require("node:fs").writeFileSync(${JSON.stringify(appPidFile)}, String(process.pid));
setTimeout(() => {}, 20_000);
`,
        );
        await writeFile(
          wrapper,
          `process.on("SIGINT", () => {});
const app = require("node:child_process").spawn(process.execPath, [${JSON.stringify(app)}], { stdio: "inherit" });
app.on("exit", (code, signal) => process.exit(signal ? 1 : (code ?? 1)));
`,
        );
        return { wrapper, appPidFile };
      }

      async function appPid(appPidFile: string): Promise<number> {
        let pid = 0;
        await vi.waitFor(async () => {
          pid = Number(await readFile(appPidFile, "utf8"));
          expect(pid).toBeGreaterThan(1);
        });
        return pid;
      }

      function isRunning(pid: number): boolean {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      }

      let ownGroup: ReturnType<typeof vi.spyOn>;
      beforeEach(() => {
        // No terminal: agents, CI and tools running --verify.
        ownGroup = vi
          .spyOn(childSignals, "startsOwnProcessGroup")
          .mockReturnValue(true);
      });
      afterEach(() => {
        ownGroup.mockRestore();
      });

      test("--verify leaves no app running when it times out", async () => {
        const { wrapper, appPidFile } = await wrappedApp();
        const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
        try {
          const func = (await runCommand.loader()) as unknown as RunFunc;
          useFakeClock();
          const error = await fastForward(
            func
              .call(
                makeContext(),
                { port: 0, host: "127.0.0.1", verify: true, timeout: 2 },
                process.execPath,
                wrapper,
              )
              .catch((err: unknown) => err),
            appPidFile,
          );
          expect(error).toBeInstanceOf(VerifyFailedError);
          const pid = await appPid(appPidFile);
          expect(spawnCapture.detached).toBe(true);
          expect(isRunning(pid)).toBe(false);
        } finally {
          warn.mockRestore();
        }
      }, 30_000);

      test("--timeout leaves no app running and exits 124", async () => {
        const { wrapper, appPidFile } = await wrappedApp();
        const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
        try {
          const func = (await runCommand.loader()) as unknown as RunFunc;
          const ctx = { ...makeContext(), process: { exitCode: undefined } };
          useFakeClock();
          await fastForward(
            func.call(
              ctx,
              { port: 0, host: "127.0.0.1", verify: false, timeout: 2 },
              process.execPath,
              wrapper,
            ),
            appPidFile,
          );
          const pid = await appPid(appPidFile);
          expect(isRunning(pid)).toBe(false);
          expect(ctx.process.exitCode).toBe(EXIT.RUN_TIMEOUT);
        } finally {
          warn.mockRestore();
        }
      }, 30_000);

      test.each(["SIGINT", "SIGTERM"] as const)(
        "%s stops the app, not just the wrapper",
        async (signal) => {
          const { wrapper, appPidFile } = await wrappedApp();
          const ctx = { ...makeContext(), process: { exitCode: undefined } };
          const func = (await runCommand.loader()) as unknown as RunFunc;
          const run = func.call(
            ctx,
            { port: 0, host: "127.0.0.1", verify: false, timeout: 0 },
            process.execPath,
            wrapper,
          );
          const pid = await appPid(appPidFile);
          signals.send(signal);
          await expect(run).resolves.toBeUndefined();
          expect(isRunning(pid)).toBe(false);
        },
        30_000,
      );

      test("passes a hangup on to the app's group", async () => {
        // Without a terminal, a supervisor's hangup to the CLI's group no
        // longer reaches the app in its own group.
        const { wrapper, appPidFile } = await wrappedApp();
        const ctx = { ...makeContext(), process: { exitCode: undefined } };
        const func = (await runCommand.loader()) as unknown as RunFunc;
        const run = func.call(
          ctx,
          { port: 0, host: "127.0.0.1", verify: false, timeout: 0 },
          process.execPath,
          wrapper,
        );
        const pid = await appPid(appPidFile);
        signals.send("SIGHUP");
        await expect(run).resolves.toBeUndefined();
        expect(isRunning(pid)).toBe(false);
      }, 30_000);

      test("--verify passes a hangup on to the app's group, then exits from it", async () => {
        const { wrapper, appPidFile } = await wrappedApp();
        // --verify re-raises the signal on itself once the app is gone; keep
        // that one from reaching the test worker.
        const kill = process.kill.bind(process);
        const selfSignals: (string | number | undefined)[] = [];
        const killSpy = vi
          .spyOn(process, "kill")
          .mockImplementation((target, signal) => {
            if (target === process.pid) {
              selfSignals.push(signal);
              return true;
            }
            return kill(target, signal);
          });
        try {
          const func = (await runCommand.loader()) as unknown as RunFunc;
          const run = func.call(
            makeContext(),
            { port: 0, host: "127.0.0.1", verify: true, timeout: 20 },
            process.execPath,
            wrapper,
          );
          const pid = await appPid(appPidFile);
          signals.send("SIGHUP");
          await expect(run).resolves.toBeUndefined();
          expect(isRunning(pid)).toBe(false);
          expect(selfSignals).toEqual(["SIGHUP"]);
        } finally {
          killSpy.mockRestore();
        }
      }, 30_000);

      test("keeps its signal handlers until the leftover app is stopped", async () => {
        // A wrapper that exits on SIGINT, and an app that ignores SIGINT and
        // SIGTERM, so stopping the leftover app takes the whole grace period.
        const appPidFile = join(tmpDir, "stubborn-pid");
        const app = join(tmpDir, "stubborn.cjs");
        const wrapper = join(tmpDir, "quick-wrapper.cjs");
        await writeFile(
          app,
          `process.on("SIGINT", () => {});
process.on("SIGTERM", () => {});
require("node:fs").writeFileSync(${JSON.stringify(appPidFile)}, String(process.pid));
setTimeout(() => {}, 20_000);
`,
        );
        await writeFile(
          wrapper,
          `require("node:child_process").spawn(process.execPath, [${JSON.stringify(app)}], { stdio: "inherit" });
setInterval(() => {}, 1000);
`,
        );
        const appStateAtRemoval: boolean[] = [];
        let pid = 0;
        const removeListener = process.removeListener.bind(process);
        const removal = vi
          .spyOn(process, "removeListener")
          .mockImplementation((event, listener) => {
            if (event === "SIGINT") {
              appStateAtRemoval.push(isRunning(pid));
            }
            return removeListener(event, listener);
          });
        try {
          const ctx = { ...makeContext(), process: { exitCode: undefined } };
          const func = (await runCommand.loader()) as unknown as RunFunc;
          const run = func.call(
            ctx,
            { port: 0, host: "127.0.0.1", verify: false, timeout: 0 },
            process.execPath,
            wrapper,
          );
          pid = await appPid(appPidFile);
          // The app ignores SIGTERM too, so stopping it takes the whole 5s
          // grace period, on the fake clock.
          useFakeClock();
          signals.send("SIGINT");
          await expect(fastForward(run)).resolves.toBeUndefined();
          expect(appStateAtRemoval).toEqual([false]);
          expect(isRunning(pid)).toBe(false);
        } finally {
          removal.mockRestore();
        }
      }, 30_000);
    });
  });

  test.each([
    { app: "dies from SIGTERM", args: () => ["sleep", "60"] },
    {
      app: "exits 0 on SIGTERM",
      // Ready once the handler is in place.
      args: (ready: string) => [
        process.execPath,
        "-e",
        `process.on('SIGTERM', () => process.exit(0)); ${markFile(ready)} setInterval(() => {}, 1000);`,
      ],
    },
  ])("--timeout exits 124 when it stops an app that $app", async ({ args }) => {
    const info = vi.spyOn(logger, "info").mockImplementation(() => {});
    try {
      const func = (await runCommand.loader()) as unknown as RunFunc;
      const ctx = { ...makeContext(), process: { exitCode: undefined } };
      const ready = readyFilePath();
      const appArgs = args(ready);
      useFakeClock();
      await fastForward(
        func.call(
          ctx,
          { port: 0, host: "127.0.0.1", verify: false, timeout: 1 },
          ...(appArgs as [string, ...string[]]),
        ),
        appArgs.length > 2 ? ready : undefined,
      );
      expect(ctx.process.exitCode).toBe(EXIT.RUN_TIMEOUT);
      expect(info.mock.calls.map((c) => String(c[0]))).toContain(
        "Stopped after 1s (--timeout)",
      );
    } finally {
      info.mockRestore();
    }
  });

  test("--timeout exits 124 when the app ignores SIGTERM and gets SIGKILL", async () => {
    const info = vi.spyOn(logger, "info").mockImplementation(() => {});
    try {
      const func = (await runCommand.loader()) as unknown as RunFunc;
      const ctx = { ...makeContext(), process: { exitCode: undefined } };
      // The app ignores SIGTERM, so the 5s grace period runs out on the fake
      // clock, which starts once the handler is in place.
      const ready = readyFilePath();
      useFakeClock();
      await fastForward(
        func.call(
          ctx,
          { port: 0, host: "127.0.0.1", verify: false, timeout: 1 },
          process.execPath,
          "-e",
          `process.on('SIGTERM', () => {}); ${markFile(ready)} setInterval(() => {}, 1000);`,
        ),
        ready,
      );
      expect(ctx.process.exitCode).toBe(EXIT.RUN_TIMEOUT);
      const lines = info.mock.calls.map((c) => String(c[0]));
      expect(lines).toContain("Stopping after 1s (--timeout)…");
      expect(lines).toContain("Stopped after 1s (--timeout)");
    } finally {
      info.mockRestore();
    }
  }, 20_000);

  test("--timeout keeps the exit code of an app that exits first", async () => {
    const func = (await runCommand.loader()) as unknown as RunFunc;
    const error = await func
      .call(
        makeContext(),
        { port: 0, host: "127.0.0.1", verify: false, timeout: 10 },
        process.execPath,
        "-e",
        "process.exit(3)",
      )
      .catch((err: unknown) => err);
    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).exitCode).toBe(3);
  });

  test("--verify with a quick-exit process throws VERIFY_FAILED", async () => {
    const func = (await runCommand.loader()) as unknown as RunFunc;
    const ctx = makeContext();

    try {
      await func.call(
        ctx,
        { port: 0, host: "127.0.0.1", verify: true, timeout: 0 },
        "true",
      );
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(VerifyFailedError);
      expect((err as CliError).message).toContain(
        "Process exited before sending any events",
      );
      expect((err as CliError).exitCode).toBe(64);
    }
  });

  test("--verify replaces a dotenv file's SENTRY_DSN and says so", async () => {
    vi.stubEnv("SENTRY_DSN", undefined);
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    await writeFile(
      join(tmpDir, ".env"),
      "SENTRY_DSN=https://k@example.invalid/1\n",
    );
    const func = (await runCommand.loader()) as unknown as RunFunc;
    try {
      await expect(
        func.call(
          makeContext(),
          { port: 0, host: "127.0.0.1", verify: true, timeout: 0 },
          process.execPath,
          "-e",
          "",
        ),
      ).rejects.toBeInstanceOf(VerifyFailedError);
      expect(spawnCapture.env?.["SENTRY_DSN"]).toMatch(APP_DSN_RE);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("Found a DSN in .env."),
      );
    } finally {
      warn.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  test("--verify with --timeout throws on timeout", async () => {
    const func = (await runCommand.loader()) as unknown as RunFunc;
    const ctx = makeContext();
    const info = vi.spyOn(logger, "info").mockImplementation(() => {});

    try {
      useFakeClock();
      await fastForward(
        func.call(
          ctx,
          { port: 0, host: "127.0.0.1", verify: true, timeout: 1 },
          "sleep",
          "60",
        ),
      );
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(VerifyFailedError);
      expect((err as CliError).message).toContain("Verification timed out");
      expect((err as CliError).exitCode).toBe(64);
      // The --verify timeout is not the plain-run --timeout.
      expect(
        info.mock.calls.some((c) => String(c[0]).includes("(--timeout)")),
      ).toBe(false);
    } finally {
      info.mockRestore();
    }
  });

  test.each([false, true])(
    "reports a missing command as command not found (verify: %s, CLI-3NK)",
    async (verify) => {
      const func = (await runCommand.loader()) as unknown as RunFunc;
      const error = await func
        .call(
          makeContext(),
          { port: 0, host: "127.0.0.1", verify, timeout: 5 },
          "nonexistent-command-that-does-not-exist",
        )
        .catch((err: unknown) => err);
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).field).toBe(COMMAND_NOT_FOUND_FIELD);
      expect((error as Error).message).toMatch(
        /^Command not found: nonexistent-command-that-does-not-exist\n/,
      );
    },
  );

  test("--verify does not hang when the spawn fails and close never fires", async () => {
    // A failed spawn has no pid and may emit `error` without `close`.
    const child = Object.assign(new EventEmitter(), {
      pid: undefined,
      exitCode: null,
      stdout: null,
      stderr: null,
      kill: vi.fn(() => false),
    });
    const spawnSpy = vi
      .spyOn(windowsSpawn, "spawnUserCommand")
      .mockImplementation(() => {
        setImmediate(() =>
          child.emit(
            "error",
            Object.assign(new Error("spawn EACCES"), { code: "EACCES" }),
          ),
        );
        return child as unknown as ChildProcess;
      });
    try {
      const func = (await runCommand.loader()) as unknown as RunFunc;
      await expect(
        func.call(
          makeContext(),
          { port: 0, host: "127.0.0.1", verify: true, timeout: 60 },
          "some-tool",
        ),
      ).rejects.toThrow('Failed to start "some-tool": spawn EACCES');
      expect(child.kill).not.toHaveBeenCalled();
    } finally {
      spawnSpy.mockRestore();
    }
  });

  test("strips leading -- separator from args", async () => {
    const func = (await runCommand.loader()) as unknown as RunFunc;
    const ctx = makeContext();

    // "-- true" should strip "--" and run "true" successfully
    await func.call(
      ctx,
      { port: 19_880, host: "127.0.0.1", verify: false, timeout: 0 },
      "--",
      "true",
    );
  });

  test("tails events from a server it did not start", async () => {
    // Reproduces the case where the Spotlight desktop app (or another
    // `sentry local serve`) already owns the port: `run` must attach as an SSE
    // consumer instead of going silent for the whole session.
    const buffer = createLocalRetentionBuffer(10).buffer;
    const { server, port } = await tryListen(buildApp(buffer), 0, "127.0.0.1");

    // preload.ts mocks fetch to block external calls; this test talks to a
    // loopback server it just started, so it needs the real implementation.
    const savedFetch = globalThis.fetch;
    const realFetch = (globalThis as { __originalFetch?: typeof fetch })
      .__originalFetch;
    if (realFetch) {
      globalThis.fetch = realFetch;
    }

    const writes: string[] = [];
    const spy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation((chunk: string | Uint8Array) => {
        writes.push(chunk.toString());
        return true;
      });

    try {
      // Buffered before we attach — SSE subscribers replay from the buffer
      // head, so this arrives regardless of connection timing.
      await fetch(`http://127.0.0.1:${port}/stream`, {
        method: "POST",
        headers: { "Content-Type": SENTRY_CONTENT_TYPE },
        body: '{"sdk":{"name":"sentry.javascript.node"}}\n{"type":"log","item_count":1,"content_type":"application/vnd.sentry.items.log+json"}\n{"items":[{"timestamp":1750000000,"level":"info","body":"Hello from the server!","attributes":{}}]}',
      });

      const func = (await runCommand.loader()) as unknown as RunFunc;
      await func.call(
        makeContext(),
        { port, host: "127.0.0.1", verify: false, timeout: 0 },
        "sleep",
        "1",
      );
    } finally {
      spy.mockRestore();
      globalThis.fetch = savedFetch;
      await shutdownServer(server);
    }

    const output = writes.join("");
    expect(output).toContain("Connected to existing server");
    expect(output).toContain("Hello from the server!");
    // A healthy attach must not emit the give-up warning.
    expect(output).not.toContain("Could not attach to the event stream");
  });

  test("attaches to a Spotlight sidecar whose /health answers with a 5xx", async () => {
    // Spotlight's sidecar sets X-Powered-By in middleware, so even an
    // unhealthy /health identifies it as a receiver to attach to.
    const buffer = createLocalRetentionBuffer(10).buffer;
    const sidecar = new Hono();
    sidecar.get("/health", (c) => {
      c.header("X-Powered-By", serverModule.SERVER_IDENTIFIER);
      return c.text("Internal Server Error", 500);
    });
    sidecar.route("/", buildApp(buffer));
    const { server, port } = await tryListen(sidecar, 0, "127.0.0.1");
    const savedFetch = globalThis.fetch;
    const realFetch = (globalThis as { __originalFetch?: typeof fetch })
      .__originalFetch;
    if (realFetch) {
      globalThis.fetch = realFetch;
    }
    const writes: string[] = [];
    const spy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation((chunk: string | Uint8Array) => {
        writes.push(chunk.toString());
        return true;
      });

    try {
      await fetch(`http://127.0.0.1:${port}/stream`, {
        method: "POST",
        headers: { "Content-Type": SENTRY_CONTENT_TYPE },
        body: '{"sdk":{"name":"sentry.javascript.node"}}\n{"type":"log","item_count":1,"content_type":"application/vnd.sentry.items.log+json"}\n{"items":[{"timestamp":1750000000,"level":"info","body":"Hello from the sidecar!","attributes":{}}]}',
      });
      const func = (await runCommand.loader()) as unknown as RunFunc;
      await func.call(
        makeContext(),
        { port, host: "127.0.0.1", verify: false, timeout: 0 },
        "sleep",
        "1",
      );
    } finally {
      spy.mockRestore();
      globalThis.fetch = savedFetch;
      await shutdownServer(server);
    }

    const output = writes.join("");
    expect(output).toContain("Connected to existing server");
    expect(output).toContain("Hello from the sidecar!");
    expect(output).not.toContain("Could not attach to the event stream");
  });

  test.each([
    { isTTY: false, written: `${JSON.stringify(TAIL_RECORD)}\n` },
    { isTTY: true, written: `${JSON.stringify(TAIL_RECORD, null, 2)}\n` },
  ])(
    "writes the record when following an existing server (TTY: $isTTY)",
    async ({ isTTY, written }) => {
      // A one-command agent workflow uses `local run --json`, including when
      // another process already owns the local receiver. `--fields` trims each
      // record; it is one line when piped, and pretty-printed on a terminal.
      const buffer = createLocalRetentionBuffer(10).buffer;
      const { server, port } = await tryListen(
        buildApp(buffer),
        0,
        "127.0.0.1",
      );
      const savedFetch = globalThis.fetch;
      const realFetch = (globalThis as { __originalFetch?: typeof fetch })
        .__originalFetch;
      if (realFetch) {
        globalThis.fetch = realFetch;
      }

      const ctx = makeContext();
      Object.assign(ctx.stdout, { isTTY });
      try {
        await fetch(`http://127.0.0.1:${port}/stream`, {
          method: "POST",
          headers: { "Content-Type": SENTRY_CONTENT_TYPE },
          body: '{"sdk":{"name":"sentry.javascript.node"}}\n{"type":"session"}\n{"timestamp":"2026-09-07T00:00:00Z"}\n{"type":"event","event_id":"event-123"}\n{"event_id":"event-123","timestamp":1750000000,"message":"JSON tail failure"}',
        });

        const func = (await runCommand.loader()) as unknown as RunFunc;
        await func.call(
          ctx,
          {
            port,
            host: "127.0.0.1",
            verify: false,
            timeout: 0,
            json: true,
            fields: ["type", "event_id", "message"],
            format: "human",
            attributes: false,
            filter: ["error"],
          },
          "sleep",
          "1",
        );
      } finally {
        globalThis.fetch = savedFetch;
        await shutdownServer(server);
      }

      expect(ctx.stdout.write.mock.calls).toEqual([[written]]);
    },
  );

  test("routes child output away from the NDJSON channel with -F json", async () => {
    const func = (await runCommand.loader()) as unknown as RunFunc;
    await func.call(
      makeContext(),
      {
        port: 0,
        host: "127.0.0.1",
        verify: false,
        timeout: 0,
        format: "json",
        attributes: false,
      },
      "true",
    );

    expect(spawnCapture.stdio).toEqual(["inherit", "pipe", "pipe"]);
  });

  describe("app output", () => {
    afterEach(() => {
      delete process.env[CAPTURING_OUTPUT_ENV];
    });

    test("records each line as a log and prints it only once", async () => {
      const buffer = createLocalRetentionBuffer(10).buffer;
      const { server, port } = await tryListen(
        buildApp(buffer),
        0,
        "127.0.0.1",
      );
      const savedFetch = globalThis.fetch;
      globalThis.fetch = originalFetch();
      const written: string[] = [];
      const record = (chunk: string | Uint8Array) => {
        written.push(chunk.toString());
        return true;
      };
      const stdoutSpy = vi
        .spyOn(process.stdout, "write")
        .mockImplementation(record);
      const stderrSpy = vi
        .spyOn(process.stderr, "write")
        .mockImplementation(record);
      try {
        const func = (await runCommand.loader()) as unknown as RunFunc;
        await func.call(
          makeContext(),
          {
            port,
            host: "127.0.0.1",
            verify: false,
            timeout: 0,
            "capture-output": true,
          },
          process.execPath,
          "-e",
          // Built at runtime, so the logged command line doesn't contain
          // them. The app outlives the flush, so the tail sees the logs.
          "console.log('hello', 'stdout'); console.error('hello', 'stderr'); setTimeout(() => {}, 1500)",
        );
      } finally {
        stdoutSpy.mockRestore();
        stderrSpy.mockRestore();
        globalThis.fetch = savedFetch;
        await shutdownServer(server);
      }

      const logs = buffer
        .read({ all: true })
        .flatMap(
          (container) => container.getParsedEnvelope()?.envelope[1] ?? [],
        )
        .flatMap(([itemHeader, payload]) =>
          itemHeader.type === "log"
            ? (payload as { items: { level: string; body: string }[] }).items
            : [],
        );
      expect(logs).toHaveLength(2);
      expect(logs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ level: "info", body: "hello stdout" }),
          expect.objectContaining({ level: "error", body: "hello stderr" }),
        ]),
      );
      // The terminal shows the app's line, and the tail doesn't repeat it.
      const output = written.join("");
      expect(output.split("hello stdout")).toHaveLength(2);
      expect(output.split("hello stderr")).toHaveLength(2);
      expect(spawnCapture.env?.[CAPTURING_OUTPUT_ENV]).toBe("1");
    });

    test("adds the logs to the JSON tail and keeps the app's lines off the terminal", async () => {
      const savedFetch = globalThis.fetch;
      globalThis.fetch = originalFetch();
      const stdout: string[] = [];
      const stderr: string[] = [];
      const stdoutSpy = vi
        .spyOn(process.stdout, "write")
        .mockImplementation((chunk: string | Uint8Array) => {
          stdout.push(chunk.toString());
          return true;
        });
      const stderrSpy = vi
        .spyOn(process.stderr, "write")
        .mockImplementation((chunk: string | Uint8Array) => {
          stderr.push(chunk.toString());
          return true;
        });
      const ctx = makeContext();
      try {
        const func = (await runCommand.loader()) as unknown as RunFunc;
        await func.call(
          ctx,
          {
            port: 0,
            host: "127.0.0.1",
            verify: false,
            timeout: 0,
            format: "json",
            "capture-output": true,
          },
          process.execPath,
          "-e",
          "console.log('ready', 'on', 3000); setTimeout(() => {}, 1500)",
        );
      } finally {
        stdoutSpy.mockRestore();
        stderrSpy.mockRestore();
        globalThis.fetch = savedFetch;
      }

      expect(stdout).toEqual([]);
      const records = ctx.stdout.write.mock.calls
        .map(([chunk]) => String(chunk))
        .join("")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(records).toEqual([
        expect.objectContaining({
          type: "log",
          level: "info",
          message: "ready on 3000",
          attributes: { "log.iostream": "stdout", "service.name": "1" },
        }),
      ]);
      expect(stderr.join("")).not.toContain("ready on 3000");
    });

    test("stops recording the app's lines once its SDK sends them as logs", async () => {
      const savedFetch = globalThis.fetch;
      globalThis.fetch = originalFetch();
      const ctx = makeContext();
      // The app prints a line, sends it as a log the way an SDK with console
      // logging does, then prints another line.
      const app = `
const line = ["server", "started", "on", "3000"].join(" ");
console.log(line);
const envelope = [
  {},
  { type: "log", item_count: 1, content_type: "application/vnd.sentry.items.log+json" },
  { items: [{ timestamp: Date.now() / 1000, level: "info", body: line, attributes: {} }] },
].map((part) => JSON.stringify(part)).join("\\n") + "\\n";
fetch(process.env.SENTRY_SPOTLIGHT, {
  method: "POST",
  headers: { "Content-Type": "application/x-sentry-envelope" },
  body: envelope,
}).then(() => setTimeout(() => {
  console.log(["after", "the", "log"].join(" "));
  setTimeout(() => {}, 1500);
}, 300));
`;
      const stderrSpy = vi
        .spyOn(process.stderr, "write")
        .mockImplementation(() => true);
      try {
        const func = (await runCommand.loader()) as unknown as RunFunc;
        await func.call(
          ctx,
          {
            port: 0,
            host: "127.0.0.1",
            verify: false,
            timeout: 0,
            format: "json",
            "capture-output": true,
          },
          process.execPath,
          "-e",
          app,
        );
      } finally {
        stderrSpy.mockRestore();
        globalThis.fetch = savedFetch;
      }

      const messages = ctx.stdout.write.mock.calls
        .map(([chunk]) => String(chunk))
        .join("")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((record) => record["type"] === "log")
        .map((record) => record["message"]);
      expect(messages).toContain("server started on 3000");
      expect(messages).not.toContain("after the log");
    });

    /** What a test app does `delay` ms after it starts. */
    type AppStep =
      | { action: "log" | "hostOnlyLog" | "print"; text: string; delay: number }
      | { action: "flood"; text: string; delay: number; count: number };
    /** Send `text` as a log, as an SDK does, without printing it. */
    const sendLog = (text: string, delay: number): AppStep => ({
      action: "log",
      text,
      delay,
    });
    const print = (text: string, delay: number): AppStep => ({
      action: "print",
      text,
      delay,
    });
    /** Print `count` numbered lines to stdout and to stderr, without a break. */
    const flood = (text: string, count: number, delay: number): AppStep => ({
      action: "flood",
      text,
      count,
      delay,
    });
    /** A test app: takes its steps from the JSON file in its first argument. */
    const STEPS_APP = `
import { readFileSync } from "node:fs";
const sendLog = (body, url = process.env.SENTRY_SPOTLIGHT) => fetch(url, {
  method: "POST",
  headers: { "Content-Type": "application/x-sentry-envelope" },
  body: [
    { sdk: { name: "sentry.javascript.node" } },
    { type: "log", item_count: 1, content_type: "application/vnd.sentry.items.log+json" },
    { items: [{ timestamp: Date.now() / 1000, level: "info", body, attributes: {} }] },
  ].map((part) => JSON.stringify(part)).join("\\n") + "\\n",
});
// As sentry-ruby does: only the host and port of SENTRY_SPOTLIGHT count.
const sendHostOnlyLog = (body) =>
  sendLog(body, new URL("/stream", process.env.SENTRY_SPOTLIGHT));
const run = {
  log: ({ text }) => sendLog(text),
  hostOnlyLog: ({ text }) => sendHostOnlyLog(text),
  print: ({ text }) => console.log(text),
  flood: ({ text, count }) => {
    for (let i = 0; i < count; i++) {
      console.log(text + " out " + i);
      console.error(text + " err " + i);
    }
  },
};
for (const step of JSON.parse(readFileSync(process.argv[2], "utf8"))) {
  setTimeout(() => run[step.action](step), step.delay);
}
setTimeout(() => {}, 3000);
`;

    /** The lines each named app wrote, as `local run --json` recorded them. */
    async function recordedLines(
      apps: Record<string, AppStep[]>,
      flags: Partial<Parameters<RunFunc>[0]> = {},
    ): Promise<{ app: unknown; line: unknown }[]> {
      const dir = await mkdtemp(join(TEST_TMP_DIR, "local-run-apps-"));
      const script = join(dir, "app.mjs");
      await writeFile(script, STEPS_APP);
      const savedFetch = globalThis.fetch;
      globalThis.fetch = originalFetch();
      const ctx = makeContext();
      const stderrSpy = vi
        .spyOn(process.stderr, "write")
        .mockImplementation(() => true);
      try {
        const func = (await runCommand.loader()) as unknown as RunFunc;
        await func.call(ctx, {
          port: 0,
          host: "127.0.0.1",
          verify: false,
          timeout: 0,
          format: "json",
          "capture-output": true,
          ...flags,
          app: await Promise.all(
            Object.entries(apps).map(async ([name, steps]) => {
              const file = join(dir, `${name}.json`);
              await writeFile(file, JSON.stringify(steps));
              return {
                name,
                command: `"${process.execPath}" "${script}" "${file}"`,
              };
            }),
          ),
        });
      } finally {
        stderrSpy.mockRestore();
        globalThis.fetch = savedFetch;
        await rm(dir, { recursive: true, force: true });
      }
      return ctx.stdout.write.mock.calls
        .map(([chunk]) => String(chunk))
        .join("")
        .trim()
        .split("\n")
        .map(
          (line) =>
            JSON.parse(line) as {
              message?: string;
              attributes?: Record<string, unknown>;
            },
        )
        .filter((record) => record.attributes?.["log.iostream"])
        .map((record) => ({
          app: record.attributes?.["service.name"],
          line: record.message,
        }));
    }

    test("keeps recording an app when another app logs the same text", async () => {
      const lines = await recordedLines({
        plain: [print("shared startup marker", 0), print("plain tail", 1500)],
        // Never prints what it logs.
        logging: [sendLog("shared startup marker", 700)],
      });
      expect(lines).toEqual([
        { app: "plain", line: "shared startup marker" },
        { app: "plain", line: "plain tail" },
      ]);
    });

    test("records every line of a chatty app, in order, next to a quiet one", async () => {
      // Far past the 2,000 waiting lines at which the app's output is paused.
      const count = 25_000;
      const lines = await recordedLines({
        chatty: [flood("chatty", count, 0), print("chatty tail", 1)],
        quiet: [
          print("quiet start", 0),
          print("quiet tail", 1500),
          // Keeps it up longer than the chatty app, as the first exit ends the
          // run. A busy machine can need more than its usual 3 seconds.
          print("never printed", 50_000),
        ],
      });
      const linesOf = (app: string, prefix = "") =>
        lines
          .filter(
            (entry) =>
              entry.app === app && String(entry.line).startsWith(prefix),
          )
          .map((entry) => entry.line);
      const numbered = (prefix: string) =>
        Array.from({ length: count }, (_, i) => `${prefix}${i}`);

      expect(linesOf("chatty", "chatty out ")).toEqual(numbered("chatty out "));
      expect(linesOf("chatty", "chatty err ")).toEqual(numbered("chatty err "));
      expect(linesOf("chatty")).toHaveLength(count * 2 + 1);
      expect(linesOf("quiet")).toEqual(["quiet start", "quiet tail"]);
    }, 60_000);

    /** Serve `app` while `run` runs. */
    async function withServer<T>(
      app: Hono,
      run: (port: number) => Promise<T>,
    ): Promise<T> {
      const { server, port } = await tryListen(app, 0, "127.0.0.1");
      try {
        return await run(port);
      } finally {
        await shutdownServer(server);
      }
    }

    /** `recordedLines` of a run in a session of a daemon in this process. */
    async function sessionLines(
      ...[apps, flags]: Parameters<typeof recordedLines>
    ): ReturnType<typeof recordedLines> {
      const controlToken = "test-control-token";
      let port = 0;
      const daemonApp = new Hono().all("*", (c) =>
        // The control plane needs the port, which is known once it listens.
        createPlane().fetch(c.req.raw, c.env),
      );
      let plane: Hono | undefined;
      const createPlane = () =>
        (plane ??= createLocalControlPlane({ controlToken, port }).app);
      return await withServer(daemonApp, async (bound) => {
        port = bound;
        vi.spyOn(daemon, "createLocalDaemonSession").mockImplementation(
          async ({ label, cwd }) => {
            const response = await originalFetch()(
              `http://127.0.0.1:${port}/_local/v1/sessions`,
              {
                method: "POST",
                headers: {
                  Authorization: `Bearer ${controlToken}`,
                  "Content-Type": "application/json",
                },
                body: JSON.stringify({ label, cwd, reuse: true }),
              },
            );
            return (await response.json()) as daemon.LocalDaemonSession;
          },
        );
        vi.spyOn(daemon, "reportLocalDaemonProcesses").mockResolvedValue(
          "reported",
        );
        vi.spyOn(daemon, "releaseLocalDaemonSession").mockResolvedValue();
        return await recordedLines(apps, { ...flags, session: "test" });
      });
    }

    const receiver = () => buildApp(createLocalRetentionBuffer().buffer);

    test.each<[string, typeof recordedLines]>([
      ["its own receiver", recordedLines],
      [
        "an existing receiver",
        (apps, flags) =>
          withServer(receiver(), (port) =>
            recordedLines(apps, { ...flags, port }),
          ),
      ],
      ["a session", sessionLines],
    ])(
      "stops recording only the app that logs its own lines, with %s",
      async (_name, linesOf) => {
        for (const action of ["log", "hostOnlyLog"] as const) {
          // oxlint-disable-next-line no-await-in-loop -- one run at a time holds the mocks
          const lines = await linesOf({
            plain: [
              print("shared startup marker", 0),
              print("plain tail", 1500),
            ],
            logging: [
              print("shared startup marker", 0),
              { action, text: "shared startup marker", delay: 700 },
              print("logging tail", 1500),
            ],
          });
          expect(lines, action).toHaveLength(3);
          expect(lines, action).toEqual(
            expect.arrayContaining([
              { app: "plain", line: "shared startup marker" },
              { app: "logging", line: "shared startup marker" },
              { app: "plain", line: "plain tail" },
            ]),
          );
        }
      },
      30_000,
    );

    test.each([
      ["--no-capture-output", { "capture-output": false }, false],
      ["a run inside a capturing run", { "capture-output": true }, true],
    ] as const)(
      "leaves the terminal to the app with %s",
      async (_name, flags, nested) => {
        if (nested) {
          process.env[CAPTURING_OUTPUT_ENV] = "1";
        }
        const func = (await runCommand.loader()) as unknown as RunFunc;
        await func.call(
          makeContext(),
          { port: 0, host: "127.0.0.1", verify: false, timeout: 0, ...flags },
          "true",
        );
        expect(spawnCapture.stdio).toBe("inherit");
      },
    );
  });

  test("warns when the existing server's stream cannot be attached", async () => {
    // `/health` answers like a receiver but `/stream` does not. Attaching
    // fails, and since `run` keeps the child alive the user would otherwise
    // get no hint that events are missing.
    const brokenApp = new Hono();
    brokenApp.get("/health", (c) => {
      c.header("X-Powered-By", serverModule.SERVER_IDENTIFIER);
      return c.text("OK");
    });
    const { server, port } = await tryListen(brokenApp, 0, "127.0.0.1");

    const savedFetch = globalThis.fetch;
    const realFetch = (globalThis as { __originalFetch?: typeof fetch })
      .__originalFetch;
    if (realFetch) {
      globalThis.fetch = realFetch;
    }

    const writes: string[] = [];
    const spy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation((chunk: string | Uint8Array) => {
        writes.push(chunk.toString());
        return true;
      });

    try {
      const func = (await runCommand.loader()) as unknown as RunFunc;
      // The child has to outlive the failed connection attempt; an
      // instant-exit command would abort the tail before it ever reports.
      await func.call(
        makeContext(),
        { port, host: "127.0.0.1", verify: false, timeout: 0 },
        "sleep",
        "1",
      );
    } finally {
      spy.mockRestore();
      globalThis.fetch = savedFetch;
      await shutdownServer(server);
    }

    expect(writes.join("")).toContain("Could not attach to the event stream");
    // The run can't see what arrived, so it doesn't claim nothing did.
    expect(writes.join("")).not.toContain(
      "Docs: https://cli.sentry.dev/commands/local/",
    );
  });

  test("injects spotlight URL under every framework client prefix", async () => {
    const func = (await runCommand.loader()) as unknown as RunFunc;
    const ctx = makeContext();

    const port = 19_881;
    const host = "127.0.0.1";
    const expectedUrl = `http://${host}:${port}/stream`;

    // `node:child_process` is mocked at module scope (see vi.mock below). The
    // mock records the env handed to spawn so we can assert against it.
    await func.call(ctx, { port, host, verify: false, timeout: 0 }, "true");

    const capturedEnv = spawnCapture.env;
    expect(capturedEnv).toBeDefined();
    // Base name read by server-side SDKs, on the app's own port.
    expect(capturedEnv?.["SENTRY_SPOTLIGHT"]).toMatch(APP_URL_RE);
    // Every framework client variant points at the same URL.
    for (const prefix of CLIENT_SPOTLIGHT_PREFIXES) {
      expect(capturedEnv?.[`${prefix}SENTRY_SPOTLIGHT`]).toBe(expectedUrl);
    }
  });

  test("lets --allowed-origin origins reach the receiver it starts", async () => {
    const func = (await runCommand.loader()) as unknown as RunFunc;
    const realTryListen = serverModule.tryListen;
    let receiver: Hono | undefined;
    const listen = vi
      .spyOn(serverModule, "tryListen")
      .mockImplementation((listenApp, ...rest) => {
        receiver = listenApp;
        return realTryListen(listenApp, ...rest);
      });
    try {
      await func.call(
        makeContext(),
        {
          port: 19_882,
          host: "127.0.0.1",
          verify: false,
          timeout: 0,
          "allowed-origin": ["https://myapp.local"],
        },
        "true",
      );
    } finally {
      listen.mockRestore();
    }

    const res = await receiver?.request("/api/1/envelope/", {
      method: "OPTIONS",
      headers: {
        Origin: "https://myapp.local",
        "Access-Control-Request-Method": "POST",
      },
    });
    expect(res?.headers.get("access-control-allow-origin")).toBe(
      "https://myapp.local",
    );
  });
});

/** A wrapped app that sends one error envelope to the injected receiver. */
const SEND_ONE_EVENT = [
  "-e",
  [
    'const id = "a".repeat(32);',
    "const body = [JSON.stringify({ event_id: id }), JSON.stringify({ type: 'event' }), JSON.stringify({ event_id: id, message: 'verify me' })].join(String.fromCharCode(10));",
    "fetch(process.env.SENTRY_SPOTLIGHT, { method: 'POST', headers: { 'content-type': 'application/x-sentry-envelope' }, body }).then(() => setTimeout(() => {}, 30000));",
  ].join(" "),
];

/**
 * Node `-e` args for an app that posts one envelope per item type, in order,
 * then stays up (or exits 0 with `thenExit`). With `sentFile`, it creates that
 * file once the receiver has taken every envelope.
 */
function sendItems(
  types: string[],
  {
    thenExit = false,
    sentFile,
  }: { thenExit?: boolean; sentFile?: string } = {},
): string[] {
  return [
    "-e",
    `const id = "b".repeat(32);
const send = (type) => fetch(process.env.SENTRY_SPOTLIGHT, { method: "POST", headers: { "content-type": "application/x-sentry-envelope" }, body: [JSON.stringify({ event_id: id }), JSON.stringify({ type }), JSON.stringify({ event_id: id, type, message: "verify me" })].join(String.fromCharCode(10)) });
(async () => { for (const type of ${JSON.stringify(types)}) await send(type); ${markFile(sentFile)} ${thenExit ? "process.exit(0);" : "setTimeout(() => {}, 30000);"} })();`,
  ];
}

/** App code that creates `file`, when there is one. */
function markFile(file: string | undefined): string {
  return file
    ? `require("node:fs").writeFileSync(${JSON.stringify(file)}, "");`
    : "";
}

/** The file an app creates once it is ready, in the test's own directory. */
function readyFilePath(): string {
  return join(tmpDir, "ready");
}

const realSetTimeout = globalThis.setTimeout;
const realSleep = (ms: number) =>
  new Promise<void>((resolve) => realSetTimeout(resolve, ms));

/**
 * Wait in real time until an app creates `file`, without moving a fake clock
 * (`vi.waitFor` advances it). Stops early once `stop` returns true.
 */
async function waitForFile(
  file: string,
  stop: () => boolean = () => false,
): Promise<void> {
  const deadline = performance.now() + 10_000;
  while (!stop() && !existsSync(file)) {
    if (performance.now() > deadline) {
      throw new Error(`The app never created ${file}`);
    }
    // oxlint-disable-next-line no-await-in-loop -- polls a real process until it is ready
    await realSleep(5);
  }
}

/**
 * Fake the clock behind run's own timers: --timeout, the --verify timeout, the
 * SIGTERM grace period and the process-group polls. The app, the receiver and
 * the file system still run in real time.
 */
function useFakeClock(): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
}

/**
 * Settle `run` on the fake clock. Until the app creates `readyFile` the clock
 * stands still, so no timeout fires before the app is up; then it runs 20
 * times faster than real time, so a 5s grace period passes in about 250ms
 * while an app that a signal stops still exits first.
 */
async function fastForward<T>(run: Promise<T>, readyFile?: string): Promise<T> {
  const state = { settled: false };
  const settle = () => {
    state.settled = true;
  };
  run.then(settle, settle);
  if (readyFile) {
    await waitForFile(readyFile, () => state.settled);
  }
  while (!state.settled) {
    // oxlint-disable-next-line no-await-in-loop -- lets real processes run between clock steps
    await realSleep(1);
    // oxlint-disable-next-line no-await-in-loop -- one clock step at a time
    await vi.advanceTimersByTimeAsync(20);
  }
  return await run;
}

/** Hold `port` on `host`; resolves undefined when something already holds it. */
async function holdPort(
  port: number,
  host: string,
): Promise<Server | undefined> {
  const server = createServer((_req, res) => res.end("OK"));
  return await new Promise((resolve, reject) => {
    server.once("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE") resolve(undefined);
      else reject(err);
    });
    server.listen(port, host, () => resolve(server));
  });
}

function closeServer(server: Server | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (!server) resolve();
    else server.close(() => resolve());
  });
}

/**
 * Make the default port look busy without binding it, so the test neither
 * depends on nor disturbs whatever else uses that port.
 */
function makeDefaultPortBusy() {
  const realTryListen = serverModule.tryListen;
  return vi
    .spyOn(serverModule, "tryListen")
    .mockImplementation((listenApp, port, hostname, options) =>
      port === DEFAULT_PORT
        ? Promise.reject(serverModule.portInUseError(port))
        : realTryListen(listenApp, port, hostname, options),
    );
}

/** A context for running `local run` through Stricli flag parsing. */
function makeParsedRunContext() {
  return {
    ...makeContext(),
    process: { ...process, exitCode: undefined },
    env: process.env,
    homeDir: tmpDir,
    configDir: tmpDir,
    stdin: process.stdin,
  } as unknown as SentryContext & { process: { exitCode?: number } };
}

describe("sentry local run with several commands", () => {
  const traceId = "4c79f60c11214eb38604f4ae0781bfb2";

  /** An envelope with one transaction from SDK `name`. */
  const transactionEnvelope = (name: string, payload: object) =>
    [
      JSON.stringify({ sdk: { name } }),
      JSON.stringify({ type: "transaction" }),
      JSON.stringify(payload),
    ].join("\n");

  /**
   * A script that sends one transaction to SENTRY_SPOTLIGHT, then keeps
   * running until it is stopped; returns its shell command.
   */
  async function appCommand(name: string, payload: object): Promise<string> {
    const script = join(tmpDir, `${name}.cjs`);
    const body = transactionEnvelope(name, payload);
    await writeFile(
      script,
      `fetch(process.env.SENTRY_SPOTLIGHT, { method: "POST", headers: { "Content-Type": "application/x-sentry-envelope" }, body: ${JSON.stringify(body)} });
setInterval(() => {}, 1000);
`,
    );
    return `"${process.execPath}" "${script}"`;
  }

  const browserTransaction = {
    transaction: "/checkout",
    contexts: { trace: { trace_id: traceId, span_id: "a39103452fcf4abc" } },
    spans: [
      {
        trace_id: traceId,
        span_id: "b2c3d4e5f6a7b8c9",
        parent_span_id: "a39103452fcf4abc",
        description: "GET http://localhost:8000/api/cart",
      },
    ],
  };
  const browser = () =>
    appCommand("sentry.javascript.react", browserTransaction);

  const apiTransaction = (parentSpanId?: string) => ({
    transaction: "GET /api/cart",
    contexts: {
      trace: {
        trace_id: traceId,
        span_id: "c3d4e5f6a7b8c9d0",
        ...(parentSpanId ? { parent_span_id: parentSpanId } : {}),
      },
    },
  });
  const api = (parentSpanId?: string) =>
    appCommand("sentry.python", apiTransaction(parentSpanId));

  test("--verify passes once one app continues another's trace, and stops them all", async () => {
    const info = vi.spyOn(logger, "info").mockImplementation(() => {});
    try {
      const func = (await runCommand.loader()) as unknown as RunFunc;
      await func.call(
        makeContext(),
        { port: 0, host: "127.0.0.1", verify: true, timeout: 20 },
        "--",
        await browser(),
        await api("b2c3d4e5f6a7b8c9"),
      );
      expect(info.mock.calls.map((c) => String(c[0]))).toContainEqual(
        "Setup verified — trace 4c79f60c links GET http://localhost:8000/api/cart (sentry.javascript.react) to GET /api/cart (sentry.python)",
      );
    } finally {
      info.mockRestore();
    }
  }, 30_000);

  test("--verify with one --app passes on its first telemetry", async () => {
    vi.spyOn(logger, "info").mockImplementation(() => {});
    const context = makeParsedRunContext();
    try {
      // One app can't link a trace across services, so its first
      // transaction is enough, as for any single command. Goes through flag
      // parsing, as a user's --app does.
      await run(
        app,
        [
          "local",
          "run",
          "--host",
          "127.0.0.1",
          "--port",
          "0",
          "--verify",
          "--timeout",
          "5",
          "--app",
          `api=${await api()}`,
        ],
        context,
      );
      expect(context.process.exitCode ?? 0).toBe(0);
    } finally {
      vi.restoreAllMocks();
    }
  }, 30_000);

  test("--verify fails when the apps send traces that never cross", async () => {
    vi.spyOn(logger, "info").mockImplementation(() => {});
    try {
      const func = (await runCommand.loader()) as unknown as RunFunc;
      await expect(
        func.call(
          makeContext(),
          { port: 0, host: "127.0.0.1", verify: true, timeout: 2 },
          await browser(),
          await api(),
        ),
      ).rejects.toThrow(
        "Verification timed out after 2s: spans from 1 trace arrived, but no service continued another's trace",
      );
    } finally {
      vi.restoreAllMocks();
    }
  }, 30_000);

  test("--verify ignores a linked trace that an existing receiver already held", async () => {
    // An earlier run left a crossing trace in the receiver this run attaches
    // to; the stream replays it, but it says nothing about these apps.
    const buffer = createLocalRetentionBuffer(10).buffer;
    const { server, port } = await tryListen(buildApp(buffer), 0, "127.0.0.1");
    const savedFetch = globalThis.fetch;
    const realFetch = (globalThis as { __originalFetch?: typeof fetch })
      .__originalFetch;
    if (realFetch) {
      globalThis.fetch = realFetch;
    }
    vi.spyOn(logger, "info").mockImplementation(() => {});
    try {
      await Promise.all(
        [
          transactionEnvelope("sentry.javascript.react", browserTransaction),
          transactionEnvelope(
            "sentry.python",
            apiTransaction("b2c3d4e5f6a7b8c9"),
          ),
        ].map((body) =>
          fetch(`http://127.0.0.1:${port}/stream`, {
            method: "POST",
            headers: { "Content-Type": SENTRY_CONTENT_TYPE },
            body,
          }),
        ),
      );
      // The receiver dates envelopes in milliseconds; start the run after.
      await new Promise((resolve) => setTimeout(resolve, 10));
      const idle = `"${process.execPath}" -e "setInterval(() => {}, 1000)"`;
      const func = (await runCommand.loader()) as unknown as RunFunc;
      await expect(
        func.call(
          makeContext(),
          { port, host: "127.0.0.1", verify: true, timeout: 2 },
          idle,
          idle,
        ),
      ).rejects.toThrow("Verification timed out after 2s: no spans arrived");
    } finally {
      vi.restoreAllMocks();
      globalThis.fetch = savedFetch;
      await shutdownServer(server);
    }
  }, 30_000);

  test("stops the other apps when one exits, with its exit code", async () => {
    vi.spyOn(logger, "info").mockImplementation(() => {});
    try {
      const func = (await runCommand.loader()) as unknown as RunFunc;
      await expect(
        func.call(
          makeContext(),
          { port: 0, host: "127.0.0.1", verify: false, timeout: 20 },
          await browser(),
          `"${process.execPath}" -e "process.exit(3)"`,
        ),
      ).rejects.toMatchObject({ exitCode: 3 });
    } finally {
      vi.restoreAllMocks();
    }
  }, 30_000);

  test.skipIf(process.platform === "win32")(
    "stops each app's whole process tree on a terminal too",
    async () => {
      vi.spyOn(logger, "info").mockImplementation(() => {});
      // On a terminal a single app shares the CLI's group; a run of
      // several shell commands must still stop what each shell started.
      vi.spyOn(childSignals, "startsOwnProcessGroup").mockReturnValue(false);
      const pidFile = join(tmpDir, "app.pid");
      const script = join(tmpDir, "app.cjs");
      await writeFile(
        script,
        `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
setInterval(() => {}, 1000);
`,
      );
      try {
        const func = (await runCommand.loader()) as unknown as RunFunc;
        // `; true` keeps the shell from exec-ing the app, so it stays a
        // grandchild of the CLI.
        const run = func.call(
          makeContext(),
          { port: 0, host: "127.0.0.1", verify: false, timeout: 20 },
          `"${process.execPath}" "${script}"; true`,
          `sleep 1; "${process.execPath}" -e "process.exit(3)"`,
        );
        await expect(run).rejects.toMatchObject({ exitCode: 3 });
        const pid = Number(await readFile(pidFile, "utf8"));
        await vi.waitFor(() => {
          expect(() => process.kill(pid, 0)).toThrow();
        });
      } finally {
        vi.restoreAllMocks();
      }
    },
    30_000,
  );
});

// Windows runners have no make.
describe.skipIf(!whichSync("make"))("sentry local run with a Makefile", () => {
  /** Run with no command, and return the start messages and the error. */
  async function runMakefile(
    flags: Partial<Parameters<RunFunc>[0]> = {},
    needs = { web: "", deps: "" },
  ) {
    // A test run started by make would find no Makefile.
    vi.stubEnv("MAKELEVEL", undefined);
    await writeFile(
      join(tmpDir, "Makefile"),
      `dev:
\t@echo "Starting..."
\t@$(MAKE) -j2 api web

deps:
\t@echo deps >> log${needs.deps}

api: deps
\t@echo api >> log; exit 3

web:${needs.web}
\t@sleep 1; echo web >> log
`,
    );
    const info = vi.spyOn(logger, "info").mockImplementation(() => {});
    vi.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const func = (await runCommand.loader()) as unknown as RunFunc;
      const error = await func
        .call(makeContext(), {
          port: 0,
          host: "127.0.0.1",
          verify: false,
          timeout: 20,
          ...flags,
        })
        .then(
          () => undefined,
          (err: unknown) => err,
        );
      return { error, infos: info.mock.calls.map((c) => String(c[0])) };
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    }
  }

  test("runs targets that go side by side as processes, until all have exited", async () => {
    const { error, infos } = await runMakefile();
    expect(infos).toContain("Detected Makefile dev target: make api, make web");
    // api fails first, and web still finishes, as with make -j.
    expect(error).toMatchObject({ exitCode: 2 });
    expect(await readFile(join(tmpDir, "log"), "utf8")).toBe(
      "deps\napi\nweb\n",
    );
  }, 30_000);

  test("makes what two targets need once, before both", async () => {
    const { infos } = await runMakefile({}, { web: " deps", deps: "" });
    expect(infos).toContain(
      "Detected Makefile dev target: make deps, make -o deps api, make -o deps web",
    );
    expect(await readFile(join(tmpDir, "log"), "utf8")).toBe(
      "deps\napi\nweb\n",
    );
  }, 30_000);

  test("starts neither target when what both need fails", async () => {
    const { error } = await runMakefile({}, { web: " deps", deps: "; exit 1" });
    expect(error).toMatchObject({ exitCode: 2 });
    expect(await readFile(join(tmpDir, "log"), "utf8")).toBe("deps\n");
  }, 30_000);

  test("starts one make with --verify", async () => {
    const { infos } = await runMakefile({ verify: true });
    expect(infos).toContain("Detected Makefile dev target: make dev");
  }, 30_000);
});

describe("sentry local run with a process-compose file", () => {
  /** A YAML-quoted command that runs `script` with Node.js. */
  async function nodeCommand(name: string, script: string): Promise<string> {
    const path = join(tmpDir, `${name}.cjs`);
    await writeFile(path, script);
    return JSON.stringify(`"${process.execPath}" "${path}"`);
  }

  /** Run with no command in `tmpDir`, which holds this file. */
  async function runFile(
    yaml: string,
    flags: Partial<Parameters<RunFunc>[0]> = {},
  ) {
    await writeFile(join(tmpDir, "process-compose.yaml"), yaml);
    vi.spyOn(logger, "info").mockImplementation(() => {});
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const func = (await runCommand.loader()) as unknown as RunFunc;
      const error = await func
        .call(makeContext(), {
          port: 0,
          host: "127.0.0.1",
          verify: false,
          timeout: 20,
          ...flags,
        })
        .then(
          () => undefined,
          (err: unknown) => err,
        );
      return { error, warnings: warn.mock.calls.map((c) => String(c[0])) };
    } finally {
      vi.restoreAllMocks();
    }
  }

  test("gives each process a DSN, unless the file sets one in its environment", async () => {
    vi.stubEnv("SENTRY_DSN", undefined);
    await mkdir(join(tmpDir, "web"));
    await writeFile(
      join(tmpDir, "web", ".env"),
      "SENTRY_DSN=https://k@o1.ingest.sentry.io/1",
    );
    const print = await nodeCommand(
      "print",
      `require("node:fs").writeFileSync(${JSON.stringify(tmpDir)} + "/" + process.env.NAME, process.env.SENTRY_DSN ?? "none");`,
    );
    await runFile(`
processes:
  plain: {command: ${print}, environment: [NAME=plain]}
  own: {command: ${print}, environment: [NAME=own, "SENTRY_DSN=https://k@o1.ingest.sentry.io/2"]}
  dotenv: {command: ${print}, working_dir: web, environment: [NAME=dotenv]}
`);
    const dsnOf = (name: string) => readFile(join(tmpDir, name), "utf8");
    expect(await dsnOf("plain")).toMatch(APP_DSN_RE);
    expect(await dsnOf("own")).toBe("https://k@o1.ingest.sentry.io/2");
    expect(await dsnOf("dotenv")).toMatch(APP_DSN_RE);
  }, 30_000);

  test("gives a Python project no DSN, and an empty one over a dotenv file's", async () => {
    vi.stubEnv("SENTRY_DSN", undefined);
    const dotenv = "SENTRY_DSN=https://k@o1.ingest.sentry.io/1";
    await mkdir(join(tmpDir, "py"));
    await writeFile(join(tmpDir, "py", "requirements.txt"), "");
    await writeFile(join(tmpDir, "py", ".env"), dotenv);
    await mkdir(join(tmpDir, "py-plain"));
    await writeFile(join(tmpDir, "py-plain", "requirements.txt"), "");
    await writeFile(join(tmpDir, "py-plain", "local.env"), dotenv);
    await mkdir(join(tmpDir, "py-js"));
    await writeFile(join(tmpDir, "py-js", "requirements.txt"), "");
    await writeFile(join(tmpDir, "py-js", "package.json"), "{}");
    const print = await nodeCommand(
      "print",
      `require("node:fs").writeFileSync(${JSON.stringify(tmpDir)} + "/" + process.env.NAME, process.env.SENTRY_DSN ?? "none");`,
    );
    const { warnings } = await runFile(`
processes:
  dotenv: {command: ${print}, working_dir: py, environment: [NAME=dotenv]}
  plain: {command: ${print}, working_dir: py-plain, environment: [NAME=plain]}
  envFile: {command: ${print}, working_dir: py-plain, env_file: local.env, environment: [NAME=envFile]}
  own: {command: ${print}, working_dir: py, environment: [NAME=own, "SENTRY_DSN=https://k@o1.ingest.sentry.io/2"]}
  mixed: {command: ${print}, working_dir: py-js, environment: [NAME=mixed]}
`);
    const dsnOf = (name: string) => readFile(join(tmpDir, name), "utf8");
    expect(await dsnOf("dotenv")).toBe("");
    expect(await dsnOf("plain")).toBe("none");
    expect(await dsnOf("envFile")).toBe("");
    expect(await dsnOf("own")).toBe("https://k@o1.ingest.sentry.io/2");
    expect(await dsnOf("mixed")).toMatch(APP_DSN_RE);
    expect(warnings).toContainEqual(
      expect.stringContaining(`Found a DSN in ${join("py", ".env")}`),
    );
  }, 30_000);

  test("runs each process in its directory, until all have exited", async () => {
    await mkdir(join(tmpDir, "web"));
    // It wins over the project's other markers.
    await writeFile(
      join(tmpDir, "package.json"),
      JSON.stringify({ scripts: { dev: "exit 9" } }),
    );
    const migrate = await nodeCommand("migrate", "process.exit(4)");
    const web = await nodeCommand(
      "web",
      `setTimeout(() => require("node:fs").writeFileSync("../web.json", JSON.stringify({ cwd: require("node:path").basename(process.cwd()), port: process.env.PORT, spotlight: process.env.SENTRY_SPOTLIGHT, rate: process.env.SENTRY_TRACES_SAMPLE_RATE, otlp: process.env.OTEL_EXPORTER_OTLP_ENDPOINT })), 1500);`,
    );
    const { error, warnings } = await runFile(`
environment: ["SENTRY_TRACES_SAMPLE_RATE=0.5", "SENTRY_SPOTLIGHT=1", "OTEL_EXPORTER_OTLP_ENDPOINT=http://collector:4318"]
processes:
  migrate: {command: ${migrate}}
  web: {command: ${web}, working_dir: web, environment: ["PORT=3000"]}
`);
    expect(
      JSON.parse(await readFile(join(tmpDir, "web.json"), "utf8")),
    ).toEqual({
      cwd: "web",
      port: "3000",
      // The run's own URL wins, or its events would go elsewhere.
      spotlight: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/stream$/),
      rate: "0.5",
      // The app's own collector stays.
      otlp: "http://collector:4318",
    });
    // The failure that the others outlived is still the run's result.
    expect(error).toMatchObject({ exitCode: 4 });
    expect(warnings).toContainEqual(
      expect.stringMatching(/migrate.* exited with code 4\.$/),
    );
  }, 30_000);

  test("starts a process once the ones it depends on are ready or done", async () => {
    const note = (text: string) =>
      `require("node:fs").appendFileSync("order.log", "${text}\\n");`;
    const web = await nodeCommand("web", note("web"));
    const setup = await nodeCommand(
      "setup",
      `setTimeout(() => { ${note("setup")} process.exit(2); }, 300);`,
    );
    const api = await nodeCommand(
      "api",
      `setTimeout(() => { ${note("api ready")} require("node:fs").writeFileSync("ready", ""); }, 600);
setTimeout(() => {}, 5000);`,
    );
    const check = await nodeCommand(
      "check",
      `process.exit(require("node:fs").existsSync("ready") ? 0 : 1);`,
    );
    const { error, warnings } = await runFile(`
processes:
  web:
    command: ${web}
    depends_on:
      setup: {condition: process_completed_successfully}
      api: {condition: process_healthy}
  setup: {command: ${setup}, success_exit_codes: [2]}
  api:
    command: ${api}
    readiness_probe:
      exec: {command: ${check}}
      period_seconds: 1
      timeout_seconds: 5
      failure_threshold: 20
`);
    expect(error).toBeUndefined();
    expect(
      (await readFile(join(tmpDir, "order.log"), "utf8")).trim().split("\n"),
    ).toEqual(["setup", "api ready", "web"]);
    expect(warnings).toEqual([expect.stringContaining("Nothing to catch")]);
  }, 30_000);

  test("skips what can't start any more, and fails", async () => {
    const started = join(tmpDir, "started");
    const setup = await nodeCommand("setup", "process.exit(4)");
    const web = await nodeCommand(
      "web",
      `require("node:fs").writeFileSync("started", "");`,
    );
    const { error, warnings } = await runFile(`
processes:
  last: {command: ${web}, depends_on: {web: {}}}
  web: {command: ${web}, depends_on: {setup: {condition: process_completed_successfully}}}
  setup: {command: ${setup}}
`);
    // The exit code of what failed, not of what was skipped for it.
    expect(error).toMatchObject({ exitCode: 4 });
    expect(existsSync(started)).toBe(false);
    expect(warnings).toEqual([
      expect.stringContaining("exited with code 4"),
      expect.stringMatching(/web.* won't start: setup did not complete/),
      expect.stringMatching(/last.* won't start: web did not start/),
    ]);
  }, 30_000);

  test("stops a process whose readiness_probe keeps failing", async () => {
    const api = await nodeCommand("api", "setInterval(() => {}, 1000);");
    const web = await nodeCommand("web", "");
    const check = await nodeCommand("check", "process.exit(1)");
    const { error, warnings } = await runFile(`
processes:
  api:
    command: ${api}
    readiness_probe: {exec: {command: ${check}}, period_seconds: 1, timeout_seconds: 5, failure_threshold: 2}
  web: {command: ${web}, depends_on: {api: {condition: process_healthy}}}
`);
    expect(error).toBeInstanceOf(CliError);
    expect(warnings).toContainEqual(
      expect.stringMatching(
        /Stopping .*api.* after \d+s: its readiness_probe failed 2 times in a row \(.*check\.cjs.* exited with code 1\)\..*failure_threshold or initial_delay_seconds/,
      ),
    );
    expect(warnings).toContainEqual(
      expect.stringMatching(/web.* won't start: api ended before it was ready/),
    );
  }, 30_000);

  test("ends when a process with exit_on_failure fails", async () => {
    const idle = await nodeCommand("idle", "setInterval(() => {}, 1000);");
    const api = await nodeCommand("api", "process.exit(3)");
    const { error } = await runFile(`
processes:
  idle: {command: ${idle}}
  api: {command: ${api}, availability: {restart: exit_on_failure}}
`);
    expect(error).toMatchObject({ exitCode: 3 });
  }, 30_000);

  test("--verify runs its only process in its directory and env", async () => {
    await mkdir(join(tmpDir, "api"));
    // Sends only when both are right, so a pass proves them.
    const api = await nodeCommand(
      "api",
      `if (process.env.PORT !== "3000" || require("node:path").basename(process.cwd()) !== "api") process.exit(5);
fetch(process.env.SENTRY_SPOTLIGHT, { method: "POST", body: ${JSON.stringify('{}\n{"type":"event"}\n{"message":"hi"}')} });
setInterval(() => {}, 1000);`,
    );
    const { error } = await runFile(
      `processes: {api: {command: ${api}, working_dir: api, environment: ["PORT=3000"]}}`,
      { verify: true },
    );
    expect(error).toBeUndefined();
  }, 30_000);

  test("does not read the file when it gets a command", async () => {
    await writeFile(join(tmpDir, "process-compose.yaml"), "not: [valid");
    vi.spyOn(logger, "info").mockImplementation(() => {});
    try {
      const func = (await runCommand.loader()) as unknown as RunFunc;
      await func.call(
        makeContext(),
        { port: 0, host: "127.0.0.1", verify: false, timeout: 20 },
        process.execPath,
        "-e",
        "",
      );
    } finally {
      vi.restoreAllMocks();
    }
  }, 30_000);

  test.skipIf(process.platform === "win32")(
    "names the shell when it is missing",
    async () => {
      vi.stubEnv("COMPOSE_SHELL", "no-such-shell");
      try {
        const { error } = await runFile("processes: {api: {command: x}}");
        expect((error as Error).message).toContain(
          "Command not found: no-such-shell",
        );
      } finally {
        vi.unstubAllEnvs();
      }
    },
    30_000,
  );
});

describe("splitAppCommands", () => {
  test("reads two or more arguments with spaces as shell commands named by position", () => {
    expect(
      splitAppCommands(["npm run dev", "python manage.py runserver"]),
    ).toEqual([
      { name: "1", command: "npm run dev" },
      { name: "2", command: "python manage.py runserver" },
    ]);
  });

  test.each([
    [["npm", "run", "dev"]],
    [["node", "-e", "process.exit(0)"]],
    [["npm run dev"]],
  ])("keeps %j as one command's argv", (args) => {
    expect(splitAppCommands(args)).toBeUndefined();
  });
});

describe("--app", () => {
  test("splits a name from its command at the first =", () => {
    expect(parseAppFlag("web=npm run dev")).toEqual({
      name: "web",
      command: "npm run dev",
    });
    expect(parseAppFlag("api=FOO=1 python manage.py runserver")).toEqual({
      name: "api",
      command: "FOO=1 python manage.py runserver",
    });
  });

  test.each([
    ["npm run dev"],
    ["web="],
    ["=npm run dev"],
    ["my app=npm start"],
    ["web@api=npm start"],
  ])("refuses %j, which has no name or no command", (value) => {
    expect(() => parseAppFlag(value)).toThrow("Write --app as name=command");
  });

  test("runs an app in its --app-cwd, or else in the folder with its name", async () => {
    await mkdir(join(tmpDir, "web"));
    await mkdir(join(tmpDir, "services", "api"), { recursive: true });
    await writeFile(join(tmpDir, "docs"), "a file");
    const apps = ["web", "api", "docs", "jobs"].map((name) =>
      parseAppFlag(`${name}=npm run dev`),
    );
    const folders = (...values: string[]) =>
      placeApps(apps, values.map(parseAppCwdFlag), tmpDir).map(
        ({ cwd }) => cwd,
      );
    expect(folders("api=services/api")).toEqual([
      join(tmpDir, "web"),
      join(tmpDir, "services", "api"),
      tmpDir,
      tmpDir,
    ]);
    expect(folders("web=.")[0]).toBe(tmpDir);
  });

  test("runs an app in the run's own directory with @root or that directory's name", async () => {
    const cwd = join(tmpDir, "my.site");
    await mkdir(join(cwd, "web"), { recursive: true });
    await mkdir(join(cwd, "my-site"));
    const place = (...names: string[]) =>
      placeApps(
        names.map((name) => parseAppFlag(`${name}=npm run dev`)),
        [],
        cwd,
      ).map((app) => [app.name, app.cwd]);
    expect(place("web@root", "@root")).toEqual([
      ["web", cwd],
      ["my-site", cwd],
    ]);
    expect(place("web", "my-site")).toEqual([
      ["web", join(cwd, "web")],
      ["my-site", cwd],
    ]);
    expect(() => place("@root", "my-site")).toThrow(
      'Two --app commands are named "my-site"',
    );
    expect(() =>
      placeApps(
        [parseAppFlag("web@root=npm run dev")],
        [parseAppCwdFlag("web=web")],
        cwd,
      ),
    ).toThrow('"web" has two folders');
  });

  test.each([
    [["services/api"], "Write --app-cwd as name=folder"],
    [["api="], "Write --app-cwd as name=folder"],
    [["ap=."], 'names "ap", but no --app has that name'],
    [["api=.", "api=."], '"api" has two folders'],
    [["api=missing"], "is not a directory"],
  ])("refuses --app-cwd %j", (values, message) => {
    expect(() =>
      placeApps(
        [parseAppFlag("api=npm run dev")],
        values.map(parseAppCwdFlag),
        tmpDir,
      ),
    ).toThrow(message);
  });

  test("refuses two apps with one name", () => {
    expect(() =>
      placeApps(
        [parseAppFlag("web=npm run dev"), parseAppFlag("web=npm start")],
        [],
        tmpDir,
      ),
    ).toThrow('Two --app commands are named "web"');
  });

  test("refuses --app-cwd without --app", async () => {
    const func = (await runCommand.loader()) as unknown as RunFunc;
    const flags = { port: 0, host: "127.0.0.1", verify: false, timeout: 0 };
    await expect(
      func.call(
        makeContext(),
        { ...flags, "app-cwd": [parseAppCwdFlag("web=.")] },
        "--",
        "npm start",
      ),
    ).rejects.toThrow("no --app has that name");
  });

  test("refuses commands after -- as well", async () => {
    const func = (await runCommand.loader()) as unknown as RunFunc;
    await expect(
      func.call(
        makeContext(),
        {
          port: 0,
          host: "127.0.0.1",
          verify: false,
          timeout: 0,
          app: [parseAppFlag("web=npm run dev")],
        },
        "--",
        "npm start",
      ),
    ).rejects.toThrow("Pass commands with --app or after --, not both.");
  });
});

describe("sentry local run --verify receiver", () => {
  useTestConfigDir("local-run-verify-");

  test("reports events as reaching Sentry Local, without a viewer link", async () => {
    const info = vi.spyOn(logger, "info").mockImplementation(() => {});
    try {
      const func = (await runCommand.loader()) as unknown as RunFunc;
      await func.call(
        makeContext(),
        { port: 0, host: "127.0.0.1", verify: true, timeout: 20 },
        process.execPath,
        ...SEND_ONE_EVENT,
      );
      const lines = info.mock.calls.map((c) => String(c[0]));
      expect(lines).toContain(
        "Setup verified — your app is sending events to Sentry Local",
      );
      expect(lines.some((line) => line.startsWith("View events at "))).toBe(
        false,
      );
    } finally {
      info.mockRestore();
    }
  });

  /** An app that posts one envelope with these item lines, then idles. */
  function sendItemLines(lines: string[], sentFile: string): string[] {
    return [
      "-e",
      `fetch(process.env.SENTRY_SPOTLIGHT, { method: 'POST', body: ${JSON.stringify(["{}", ...lines].join("\n"))} }).then(() => { ${markFile(sentFile)} setTimeout(() => {}, 30000); });`,
    ];
  }
  const invalidEvent = ['{"type":"event","length":8}', "not-json"];
  const session = ['{"type":"session"}', "{}"];
  const transaction = ['{"type":"transaction"}', '{"type":"transaction"}'];
  const validEvent = ['{"type":"event"}', '{"message":"verify me"}'];

  /**
   * Run --verify with an app that sends `lines`. With `timesOut`, the 2s
   * timeout runs on the fake clock once the receiver has them.
   */
  async function verifyWithItems(
    filter: NonNullable<Parameters<RunFunc>[0]["filter"]>,
    lines: string[],
    { timesOut }: { timesOut: boolean },
  ): Promise<unknown> {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const info = vi.spyOn(logger, "info").mockImplementation(() => {});
    try {
      const func = (await runCommand.loader()) as unknown as RunFunc;
      const sentFile = readyFilePath();
      if (timesOut) {
        useFakeClock();
      }
      const run = func
        .call(
          makeContext(),
          { port: 0, host: "127.0.0.1", verify: true, timeout: 2, filter },
          process.execPath,
          ...sendItemLines(lines, sentFile),
        )
        .catch((err: unknown) => err);
      return await (timesOut ? fastForward(run, sentFile) : run);
    } finally {
      warn.mockRestore();
      info.mockRestore();
    }
  }

  test.each([
    ["alone", [], invalidEvent],
    ["with a session", [], [...invalidEvent, ...session]],
    ["with a session under -f error", ["error"], [...invalidEvent, ...session]],
    [
      "with filtered-out telemetry",
      ["error"],
      [...invalidEvent, ...transaction],
    ],
  ] as const)(
    "does not verify on an event that is not JSON %s",
    async (_name, filter, lines) => {
      const error = await verifyWithItems([...filter], [...lines], {
        timesOut: true,
      });
      expect(error).toBeInstanceOf(VerifyFailedError);
      expect((error as Error).message).toContain("Verification timed out");
    },
  );

  test("verifies on a valid error next to an event that is not JSON", async () => {
    expect(
      await verifyWithItems(["error"], [...invalidEvent, ...validEvent], {
        timesOut: false,
      }),
    ).toBeUndefined();
  });

  test.each([
    {
      sent: ["session", "client_report"],
      filter: [],
      message:
        "Verification timed out after 2s: the SDK connected but sent only session, client_report",
    },
    {
      sent: ["transaction", "log"],
      filter: ["error" as const],
      message:
        "Verification timed out after 2s: the SDK connected but sent only transaction, log (nothing matching -f error)",
    },
  ])(
    "times out when only $sent arrive (filter: $filter)",
    async ({ sent, filter, message }) => {
      const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
      try {
        const func = (await runCommand.loader()) as unknown as RunFunc;
        const sentFile = readyFilePath();
        useFakeClock();
        const error = await fastForward(
          func
            .call(
              makeContext(),
              { port: 0, host: "127.0.0.1", verify: true, timeout: 2, filter },
              process.execPath,
              ...sendItems(sent, { sentFile }),
            )
            .catch((err: unknown) => err),
          sentFile,
        );
        expect(error).toBeInstanceOf(VerifyFailedError);
        expect((error as CliError).message).toBe(message);
        expect((error as CliError).exitCode).toBe(64);
        // The SDK reached the receiver, so the DSN hint would mislead.
        expect(
          warn.mock.calls.map((c) => String(c[0])).join("\n"),
        ).not.toContain("SENTRY_DSN");
      } finally {
        warn.mockRestore();
      }
    },
  );

  test("strips terminal escapes and line breaks from item types in the error", async () => {
    const func = (await runCommand.loader()) as unknown as RunFunc;
    const sentFile = readyFilePath();
    useFakeClock();
    const error = await fastForward(
      func
        .call(
          makeContext(),
          {
            port: 0,
            host: "127.0.0.1",
            verify: true,
            timeout: 2,
            filter: ["error" as const],
          },
          process.execPath,
          ...sendItems(["\u001b[31mevil\u001b[0m\nError: forged \u202eline"], {
            sentFile,
          }),
        )
        .catch((err: unknown) => err),
      sentFile,
    );
    expect(error).toBeInstanceOf(VerifyFailedError);
    expect((error as CliError).message).toBe(
      "Verification timed out after 2s: the SDK connected but sent only evil Error: forged line (nothing matching -f error)",
    );
  });

  test("says the SDK connected when the app exits after only a session", async () => {
    const func = (await runCommand.loader()) as unknown as RunFunc;
    const error = await func
      .call(
        makeContext(),
        { port: 0, host: "127.0.0.1", verify: true, timeout: 20, filter: [] },
        process.execPath,
        ...sendItems(["session"], { thenExit: true }),
      )
      .catch((err: unknown) => err);
    expect(error).toBeInstanceOf(VerifyFailedError);
    expect((error as CliError).message).toBe(
      "Process exited before verifying: the SDK connected but sent only session",
    );
    expect((error as CliError).exitCode).toBe(64);
  });

  test.each([
    { sent: ["session", "log"], filter: [] },
    { sent: ["session", "check_in"], filter: [] },
    { sent: ["transaction", "event"], filter: ["error" as const] },
  ])(
    "verifies once $sent arrive (filter: $filter)",
    async ({ sent, filter }) => {
      const info = vi.spyOn(logger, "info").mockImplementation(() => {});
      try {
        const func = (await runCommand.loader()) as unknown as RunFunc;
        await func.call(
          makeContext(),
          { port: 0, host: "127.0.0.1", verify: true, timeout: 20, filter },
          process.execPath,
          ...sendItems(sent),
        );
        expect(info.mock.calls.map((c) => String(c[0]))).toContain(
          "Setup verified — your app is sending events to Sentry Local",
        );
      } finally {
        info.mockRestore();
      }
    },
  );

  test("verifies on a free port when the default port is busy", async () => {
    const busy = makeDefaultPortBusy();
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const context = makeParsedRunContext();
    try {
      const started = Date.now();
      // Goes through flag parsing, so --port is omitted the way a user omits it.
      await run(
        app,
        [
          "local",
          "run",
          "--verify",
          "--host",
          "127.0.0.1",
          "--timeout",
          "20",
          "--",
          process.execPath,
          ...SEND_ONE_EVENT,
        ],
        context,
      );
      expect(context.process.exitCode ?? 0).toBe(0);
      const receiver = new URL(
        spawnCapture.env?.["VITE_SENTRY_SPOTLIGHT"] ?? "",
      );
      expect(receiver.pathname).toBe("/stream");
      expect(Number(receiver.port)).not.toBe(DEFAULT_PORT);
      expect(Number(receiver.port)).toBeGreaterThan(0);
      // Client-side variants get the fallback port too, not the default.
      expect(spawnCapture.env?.["NEXT_PUBLIC_SENTRY_SPOTLIGHT"]).toBe(
        receiver.href,
      );
      expect(warn).not.toHaveBeenCalledWith(
        expect.stringContaining("retrying"),
      );
      expect(Date.now() - started).toBeLessThan(5000);
    } finally {
      warn.mockRestore();
      busy.mockRestore();
    }
  }, 30_000);

  test("says which port it used when verify on a fallback port times out", async () => {
    const busy = makeDefaultPortBusy();
    const info = vi.spyOn(logger, "info").mockImplementation(() => {});
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const context = makeParsedRunContext();
    try {
      useFakeClock();
      await fastForward(
        run(
          app,
          [
            "local",
            "run",
            "--verify",
            "--host",
            "127.0.0.1",
            "--timeout",
            "1",
            "--",
            process.execPath,
            "-e",
            "setTimeout(() => {}, 30000)",
          ],
          context,
        ),
      );
      expect(context.process.exitCode).toBe(EXIT.VERIFY_FAILED);
      const port = new URL(spawnCapture.env?.["VITE_SENTRY_SPOTLIGHT"] ?? "")
        .port;
      const notice = `Port ${DEFAULT_PORT} is held by another process, so this run listens on port ${port} instead. SDKs that hard-code ${DEFAULT_PORT} won't reach it; make sure they read SENTRY_SPOTLIGHT.`;
      // Once when it binds, and again when nothing arrived.
      expect(info).toHaveBeenCalledWith(notice);
      expect(warn).toHaveBeenCalledWith(notice);
    } finally {
      info.mockRestore();
      warn.mockRestore();
      busy.mockRestore();
    }
  }, 30_000);

  test("fails fast when an explicit --port is busy", async () => {
    const holder = await holdPort(0, "127.0.0.1");
    const address = holder?.address();
    if (!address || typeof address === "string")
      throw new Error("Expected a TCP address");
    spawnCapture.env = undefined;
    try {
      const func = (await runCommand.loader()) as unknown as RunFunc;
      const started = Date.now();
      const error = await func
        .call(
          makeContext(),
          { port: address.port, host: "127.0.0.1", verify: true, timeout: 20 },
          "true",
        )
        .catch((err: unknown) => err);
      expect(error).toBeInstanceOf(ValidationError);
      expect(error).toMatchObject({
        field: PORT_IN_USE_FIELD,
        message: expect.stringContaining(
          `Port ${address.port} is already in use`,
        ),
      });
      expect((error as Error).message).toContain("omit --port");
      expect(Date.now() - started).toBeLessThan(5000);
      expect(spawnCapture.env).toBeUndefined();
    } finally {
      await closeServer(holder);
    }
  }, 30_000);
});

describe("sentry local run messages", () => {
  useTestConfigDir("local-run-messages-");

  /** Answer like `isServerRunning` does when the daemon holds `port`. */
  function makeDaemonHoldPort(port: number) {
    const realIsServerRunning = serverModule.isServerRunning;
    return vi
      .spyOn(serverModule, "isServerRunning")
      .mockImplementation((url) =>
        new URL(url).port === String(port)
          ? Promise.reject(
              new ValidationError(
                "A Sentry Local daemon is using this port. Add --session <name> or choose another --port.",
                PORT_HELD_BY_DAEMON_FIELD,
              ),
            )
          : realIsServerRunning(url),
      );
  }

  test("plain run captures on a free port while the daemon holds the default port", async () => {
    const daemonPort = makeDaemonHoldPort(DEFAULT_PORT);
    const busy = makeDefaultPortBusy();
    const info = vi.spyOn(logger, "info").mockImplementation(() => {});
    const context = makeParsedRunContext();
    try {
      await run(
        app,
        [
          "local",
          "run",
          "--host",
          "127.0.0.1",
          "--",
          process.execPath,
          "-e",
          "",
        ],
        context,
      );
      expect(context.process.exitCode ?? 0).toBe(0);
      const receiver = new URL(
        spawnCapture.env?.["VITE_SENTRY_SPOTLIGHT"] ?? "",
      );
      expect(Number(receiver.port)).not.toBe(DEFAULT_PORT);
      expect(Number(receiver.port)).toBeGreaterThan(0);
      expect(info).toHaveBeenCalledWith(
        `Port ${DEFAULT_PORT} is held by the Local daemon, so this run listens on port ${receiver.port} instead. SDKs that hard-code ${DEFAULT_PORT} won't reach it; make sure they read SENTRY_SPOTLIGHT.`,
      );
    } finally {
      info.mockRestore();
      busy.mockRestore();
      daemonPort.mockRestore();
    }
  }, 30_000);

  test("plain run captures on a free port while another process holds the default port", async () => {
    // Something that isn't a receiver, such as `python -m http.server 8969`,
    // answers /health without the receiver header.
    const realFetch = (globalThis as { __originalFetch?: typeof fetch })
      .__originalFetch;
    if (!realFetch) throw new Error("Expected the native fetch");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : input);
        return url.port === String(DEFAULT_PORT)
          ? new Response("Not Found", { status: 404 })
          : await realFetch(input, init);
      }),
    );
    const info = vi.spyOn(logger, "info").mockImplementation(() => {});
    const context = makeParsedRunContext();
    try {
      await run(
        app,
        [
          "local",
          "run",
          "--host",
          "127.0.0.1",
          "--",
          process.execPath,
          "-e",
          "",
        ],
        context,
      );
      expect(context.process.exitCode ?? 0).toBe(0);
      const receiver = new URL(
        spawnCapture.env?.["VITE_SENTRY_SPOTLIGHT"] ?? "",
      );
      expect(Number(receiver.port)).not.toBe(DEFAULT_PORT);
      expect(Number(receiver.port)).toBeGreaterThan(0);
      expect(info).toHaveBeenCalledWith(
        `Port ${DEFAULT_PORT} is held by another process, so this run listens on port ${receiver.port} instead. SDKs that hard-code ${DEFAULT_PORT} won't reach it; make sure they read SENTRY_SPOTLIGHT.`,
      );
      expect(info).not.toHaveBeenCalledWith(
        expect.stringContaining("Connected to existing server"),
      );
    } finally {
      info.mockRestore();
      vi.unstubAllGlobals();
    }
  }, 30_000);

  test("plain run fails when another process holds an explicit --port", async () => {
    const holder = await holdPort(0, "127.0.0.1");
    const address = holder?.address();
    if (!address || typeof address === "string")
      throw new Error("Expected a TCP address");
    const savedFetch = globalThis.fetch;
    const realFetch = (globalThis as { __originalFetch?: typeof fetch })
      .__originalFetch;
    if (realFetch) {
      globalThis.fetch = realFetch;
    }
    spawnCapture.env = undefined;
    try {
      const func = (await runCommand.loader()) as unknown as RunFunc;
      const error = await func
        .call(
          makeContext(),
          { port: address.port, host: "127.0.0.1", verify: false, timeout: 0 },
          "true",
        )
        .catch((err: unknown) => err);
      expect(error).toBeInstanceOf(ValidationError);
      expect(error).toMatchObject({
        field: PORT_IN_USE_FIELD,
        message: expect.stringContaining(
          `Port ${address.port} is already in use by another process`,
        ),
      });
      expect(spawnCapture.env).toBeUndefined();
    } finally {
      globalThis.fetch = savedFetch;
      await closeServer(holder);
    }
  });

  test("plain run probes again when another process takes the port before the bind", async () => {
    // Nothing answered the first probe, but by the bind something that is not
    // a receiver holds the port; attaching to it would lose every event.
    const realIsServerRunning = serverModule.isServerRunning;
    let defaultPortProbes = 0;
    const probe = vi
      .spyOn(serverModule, "isServerRunning")
      .mockImplementation((url) => {
        if (new URL(url).port !== String(DEFAULT_PORT)) {
          return realIsServerRunning(url);
        }
        defaultPortProbes += 1;
        return defaultPortProbes === 1
          ? Promise.resolve(false)
          : Promise.reject(serverModule.portInUseError(DEFAULT_PORT));
      });
    const busy = makeDefaultPortBusy();
    const info = vi.spyOn(logger, "info").mockImplementation(() => {});
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const context = makeParsedRunContext();
    try {
      await run(
        app,
        [
          "local",
          "run",
          "--host",
          "127.0.0.1",
          "--",
          process.execPath,
          "-e",
          "",
        ],
        context,
      );
      expect(context.process.exitCode ?? 0).toBe(0);
      expect(defaultPortProbes).toBe(2);
      const receiver = new URL(
        spawnCapture.env?.["VITE_SENTRY_SPOTLIGHT"] ?? "",
      );
      expect(Number(receiver.port)).not.toBe(DEFAULT_PORT);
      expect(info).toHaveBeenCalledWith(
        `Port ${DEFAULT_PORT} is held by another process, so this run listens on port ${receiver.port} instead. SDKs that hard-code ${DEFAULT_PORT} won't reach it; make sure they read SENTRY_SPOTLIGHT.`,
      );
      expect(warn).not.toHaveBeenCalledWith(
        expect.stringContaining("attaching to it instead"),
      );
    } finally {
      info.mockRestore();
      warn.mockRestore();
      busy.mockRestore();
      probe.mockRestore();
    }
  }, 30_000);

  test("plain run still fails when the daemon holds an explicit --port", async () => {
    const daemonPort = makeDaemonHoldPort(45_678);
    spawnCapture.env = undefined;
    try {
      const func = (await runCommand.loader()) as unknown as RunFunc;
      const error = await func
        .call(
          makeContext(),
          { port: 45_678, host: "127.0.0.1", verify: false, timeout: 0 },
          "true",
        )
        .catch((err: unknown) => err);
      expect(error).toMatchObject({ field: PORT_HELD_BY_DAEMON_FIELD });
      expect(spawnCapture.env).toBeUndefined();
    } finally {
      daemonPort.mockRestore();
    }
  });

  test("--verify reports a crashed app once", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const func = (await runCommand.loader()) as unknown as RunFunc;
      const error = await func
        .call(
          makeContext(),
          { port: 0, host: "127.0.0.1", verify: true, timeout: 20 },
          process.execPath,
          "-e",
          "process.exit(1)",
        )
        .catch((err: unknown) => err);
      expect(error).toBeInstanceOf(VerifyFailedError);
      expect((error as Error).message).toBe("Process crashed with code 1");
      expect(warn).not.toHaveBeenCalledWith(
        expect.stringContaining("Process crashed"),
      );
    } finally {
      warn.mockRestore();
    }
  });

  test("--verify tells a Wrangler Worker to get a request when it times out", async () => {
    const dir = await mkdtemp(join(TEST_TMP_DIR, "local-run-wrangler-"));
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      await writeFile(join(dir, "wrangler.jsonc"), "{}");
      const fakeWrangler = join(dir, "wrangler");
      // A Worker that waits for a request and never gets one.
      await writeFile(fakeWrangler, "#!/bin/sh\nexec sleep 30\n");
      await chmod(fakeWrangler, 0o755);
      const func = (await runCommand.loader()) as unknown as RunFunc;
      useFakeClock();
      const error = await fastForward(
        func
          .call(
            makeContext(dir),
            { port: 0, host: "127.0.0.1", verify: true, timeout: 1 },
            fakeWrangler,
            "dev",
          )
          .catch((err: unknown) => err),
      );
      expect(error).toBeInstanceOf(VerifyFailedError);
      expect((error as Error).message).toBe(
        "Verification timed out after 1s — no events received from the SDK",
      );
      const warnings = warn.mock.calls.map((c) => String(c[0]));
      expect(warnings).toContainEqual(
        `A Worker sends nothing until it handles a request, so send one to it while --verify waits. ${wranglerSetupHint()}`,
      );
      expect(warnings.join("\n")).not.toContain("Verification timed out");
      expect(warnings.join("\n")).not.toContain("SENTRY_DSN");
    } finally {
      warn.mockRestore();
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test("--verify says which SDKs need the run's DSN when it times out", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const func = (await runCommand.loader()) as unknown as RunFunc;
      useFakeClock();
      const error = await fastForward(
        func
          .call(
            makeContext(),
            { port: 0, host: "127.0.0.1", verify: true, timeout: 1 },
            "sleep",
            "30",
          )
          .catch((err: unknown) => err),
      );
      expect(error).toBeInstanceOf(VerifyFailedError);
      expect(warn).toHaveBeenCalledWith(
        "SDKs that ignore SENTRY_SPOTLIGHT, such as Go and Rust, send here only when the code sets no DSN.",
      );
    } finally {
      warn.mockRestore();
    }
  }, 30_000);
});
