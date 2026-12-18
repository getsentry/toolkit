/**
 * Tests for `sentry monitor run` command func().
 *
 * Uses a real child process (`node -e ...`) to verify exit-code propagation,
 * the `SENTRY_MONITOR_SLUG` env var, and that check-in send failures do not
 * abort the wrapped command. The envelope transport is mocked.
 */

import type { SentryContext } from "../../../src/context.js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { runCommand } from "../../../src/commands/monitor/run.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn
import * as apiClient from "../../../src/lib/api-client.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn
import * as auth from "../../../src/lib/db/auth.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn
import * as transport from "../../../src/lib/envelope/transport.js";
import {
  ApiError,
  COMMAND_NOT_FOUND_FIELD,
  ValidationError,
} from "../../../src/lib/errors.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn
import * as windowsSpawn from "../../../src/lib/windows-spawn.js";
import {
  useTestConfigDir,
  loadCommand,
  type TestCommandFunction,
} from "../../helpers.js";
import type { SentryMonitor, Writer } from "../../../src/types/index.js";

useTestConfigDir("monitor-run-");

const SAAS_DSN = "https://abc123@o1.ingest.us.sentry.io/999";

const NODE = process.execPath;

function makeContext() {
  return {
    ctx: {
      stdout: { write: vi.fn<Writer["write"]>(() => true) },
      stderr: { write: vi.fn<Writer["write"]>(() => true) },
      cwd: "/tmp",
    },
  };
}

describe("monitor runCommand.func()", () => {
  let func: TestCommandFunction<SentryContext>;
  let sendSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    func = await loadCommand(runCommand);
    sendSpy = vi
      .spyOn(transport, "sendEnvelopeRequest")
      .mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("sends in_progress then ok check-ins for a successful command", async () => {
    const { ctx } = makeContext();
    await func.call(
      ctx,
      { dsn: SAAS_DSN, environment: "production" },
      "my-job",
      NODE,
      "-e",
      "process.exit(0)",
    );

    expect(sendSpy).toHaveBeenCalledTimes(2);
    const openBody = sendSpy.mock.calls[0]?.[1] as string;
    const closeBody = sendSpy.mock.calls[1]?.[1] as string;
    expect(openBody).toContain('"type":"check_in"');
    expect(openBody).toContain('"status":"in_progress"');
    expect(openBody).toContain('"monitor_slug":"my-job"');
    expect(closeBody).toContain('"status":"ok"');
    // close check-in carries a duration; open does not
    expect(closeBody).toContain('"duration"');
  });

  test("sends error check-in and propagates non-zero exit code", async () => {
    const { ctx } = makeContext();
    await expect(
      func.call(
        ctx,
        { dsn: SAAS_DSN, environment: "production" },
        "my-job",
        NODE,
        "-e",
        "process.exit(3)",
      ),
    ).rejects.toMatchObject({ exitCode: 3 });

    expect(sendSpy).toHaveBeenCalledTimes(2);
    const closeBody = sendSpy.mock.calls[1]?.[1] as string;
    expect(closeBody).toContain('"status":"error"');
  });

  /** The JSON records `monitor run --json` wrote, one per line. */
  function records(ctx: ReturnType<typeof makeContext>["ctx"]) {
    return ctx.stdout.write.mock.calls
      .map((c) => c[0])
      .join("")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  }

  test("--json writes the command's lines as records, then the result", async () => {
    const { ctx } = makeContext();
    await func.call(
      ctx,
      { dsn: SAAS_DSN, environment: "staging", json: true },
      "my-job",
      NODE,
      "-e",
      "console.log('one'); console.error('oops'); process.stdout.write('two')",
    );

    const written = records(ctx);
    const output = written.filter((r) => r.type === "output");
    expect(output).toHaveLength(3);
    expect(output.filter((r) => r.stream === "stdout")).toEqual([
      { type: "output", stream: "stdout", text: "one" },
      { type: "output", stream: "stdout", text: "two" },
    ]);
    expect(output.filter((r) => r.stream === "stderr")).toEqual([
      { type: "output", stream: "stderr", text: "oops" },
    ]);
    const result = written.at(-1);
    expect(result).toMatchObject({
      type: "result",
      monitorSlug: "my-job",
      environment: "staging",
      status: "ok",
      exitCode: 0,
    });
    expect(result.checkInId).toMatch(/^[0-9a-f]{32}$/);
    expect(result.duration).toBeTypeOf("number");
    // Nothing reaches the terminal.
    expect(ctx.stderr.write).not.toHaveBeenCalled();
  });

  test("--json writes the result and keeps the exit code of a failed command", async () => {
    const { ctx } = makeContext();
    await expect(
      func.call(
        ctx,
        { dsn: SAAS_DSN, environment: "production", json: true },
        "my-job",
        NODE,
        "-e",
        "process.exit(3)",
      ),
    ).rejects.toMatchObject({ exitCode: 3 });

    expect(records(ctx)).toEqual([
      expect.objectContaining({ type: "result", status: "error", exitCode: 3 }),
    ]);
  });

  test("without --json the command writes nothing of its own", async () => {
    const { ctx } = makeContext();
    await func.call(
      ctx,
      { dsn: SAAS_DSN, environment: "production" },
      "my-job",
      NODE,
      "-e",
      "process.exit(0)",
    );
    expect(ctx.stdout.write).not.toHaveBeenCalled();
  });

  test("passes SENTRY_MONITOR_SLUG to the child environment", async () => {
    const { ctx } = makeContext();
    // Child exits 0 only if SENTRY_MONITOR_SLUG matches; else exits 1.
    await func.call(
      ctx,
      { dsn: SAAS_DSN, environment: "production" },
      "env-check-job",
      NODE,
      "-e",
      "process.exit(process.env.SENTRY_MONITOR_SLUG === 'env-check-job' ? 0 : 1)",
    );
    // No throw => exit 0 => env var was present and correct.
    const closeBody = sendSpy.mock.calls[1]?.[1] as string;
    expect(closeBody).toContain('"status":"ok"');
  });

  test("check-in send failure does not abort the wrapped command", async () => {
    sendSpy.mockRejectedValue(new Error("network down"));
    const { ctx } = makeContext();
    // Command still runs and succeeds despite check-in failures.
    await expect(
      func.call(
        ctx,
        { dsn: SAAS_DSN, environment: "production" },
        "my-job",
        NODE,
        "-e",
        "process.exit(0)",
      ),
    ).resolves.toBeUndefined();
    expect(sendSpy).toHaveBeenCalledTimes(2);
  });

  test("upsert config from --schedule appears on the open check-in only", async () => {
    const { ctx } = makeContext();
    await func.call(
      ctx,
      {
        dsn: SAAS_DSN,
        environment: "production",
        schedule: "0 * * * *",
        "max-runtime": 30,
      },
      "scheduled-job",
      NODE,
      "-e",
      "process.exit(0)",
    );

    const openBody = sendSpy.mock.calls[0]?.[1] as string;
    const closeBody = sendSpy.mock.calls[1]?.[1] as string;
    expect(openBody).toContain('"monitor_config"');
    expect(openBody).toContain('"0 * * * *"');
    expect(closeBody).not.toContain('"monitor_config"');
  });

  test("missing command throws ValidationError", async () => {
    const { ctx } = makeContext();
    await expect(
      func.call(ctx, { dsn: SAAS_DSN, environment: "production" }, "my-job"),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  test("missing monitor slug throws ValidationError", async () => {
    const { ctx } = makeContext();
    await expect(
      func.call(ctx, { dsn: SAAS_DSN, environment: "production" }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  test("a setting without --schedule and without a login throws ValidationError", async () => {
    vi.spyOn(auth, "isAuthenticated").mockReturnValue(false);
    const getMonitorSpy = vi.spyOn(apiClient, "getMonitor");
    const { ctx } = makeContext();
    await expect(
      func.call(
        ctx,
        { dsn: SAAS_DSN, environment: "production", "max-runtime": 30 },
        "my-job",
        NODE,
        "-e",
        "process.exit(0)",
      ),
    ).rejects.toBeInstanceOf(ValidationError);
    // No check-ins sent because validation fails before any send.
    expect(sendSpy).not.toHaveBeenCalled();
    expect(getMonitorSpy).not.toHaveBeenCalled();
  });

  test("a setting without --schedule keeps the current schedule when logged in", async () => {
    vi.spyOn(auth, "isAuthenticated").mockReturnValue(true);
    const getMonitorSpy = vi.spyOn(apiClient, "getMonitor").mockResolvedValue({
      config: { schedule_type: "interval", schedule: [1, "hour"] },
    } as SentryMonitor);
    const { ctx } = makeContext();
    await func.call(
      ctx,
      { dsn: SAAS_DSN, environment: "production", "max-runtime": 30 },
      "my-job",
      NODE,
      "-e",
      "process.exit(0)",
    );

    expect(getMonitorSpy).toHaveBeenCalledWith("1", "999", "my-job");
    const openBody = sendSpy.mock.calls[0]?.[1] as string;
    expect(openBody).toContain(
      '"monitor_config":{"schedule":{"type":"interval","value":1,"unit":"hour"},"max_runtime":30}',
    );
  });

  test("a setting without --schedule for a new monitor asks for --schedule", async () => {
    vi.spyOn(auth, "isAuthenticated").mockReturnValue(true);
    vi.spyOn(apiClient, "getMonitor").mockRejectedValue(
      new ApiError("Failed to get monitor", 404),
    );
    const { ctx } = makeContext();
    await expect(
      func.call(
        ctx,
        { dsn: SAAS_DSN, environment: "production", "max-runtime": 30 },
        "new-job",
        NODE,
        "-e",
        "process.exit(0)",
      ),
    ).rejects.toThrow("Pass --schedule to create it");
    expect(sendSpy).not.toHaveBeenCalled();
  });

  test("non-existent binary throws a command-not-found error and sends error check-in", async () => {
    const { ctx } = makeContext();
    const error = await func
      .call(
        ctx,
        { dsn: SAAS_DSN, environment: "production" },
        "my-job",
        "this-binary-does-not-exist-xyz",
      )
      .catch((err: unknown) => err);
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).field).toBe(COMMAND_NOT_FOUND_FIELD);
    expect((error as Error).message).toContain(
      "Command not found: this-binary-does-not-exist-xyz",
    );
    // Both check-ins are still sent; the close one reports an error.
    expect(sendSpy).toHaveBeenCalledTimes(2);
    const closeBody = sendSpy.mock.calls[1]?.[1] as string;
    expect(closeBody).toContain('"status":"error"');
  });
  test("still runs the command when the working directory was deleted", async () => {
    // context.cwd falls back to a stale PWD then; the child must not be
    // started there, or spawn fails with ENOENT.
    const { ctx } = makeContext();
    ctx.cwd = "/nonexistent-deleted-worktree";
    await func.call(
      ctx,
      { dsn: SAAS_DSN, environment: "production" },
      "my-job",
      NODE,
      "-e",
      "process.exit(0)",
    );
    expect(sendSpy.mock.calls[1]?.[1] as string).toContain('"status":"ok"');
  });

  test("sends an error check-in when the command cannot be started", async () => {
    // e.g. a .cmd argument with a line break on Windows: the throw must not
    // leave the monitor stuck in_progress.
    const spawnSpy = vi
      .spyOn(windowsSpawn, "spawnUserCommand")
      .mockImplementation(() => {
        throw new ValidationError("bad argument", "command");
      });
    try {
      const { ctx } = makeContext();
      await expect(
        func.call(
          ctx,
          { dsn: SAAS_DSN, environment: "production" },
          "my-job",
          NODE,
        ),
      ).rejects.toThrow("bad argument");
      expect(sendSpy).toHaveBeenCalledTimes(2);
      expect(sendSpy.mock.calls[1]?.[1] as string).toContain(
        '"status":"error"',
      );
    } finally {
      spawnSpy.mockRestore();
    }
  });
});
