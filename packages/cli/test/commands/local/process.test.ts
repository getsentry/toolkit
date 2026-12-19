/**
 * `sentry local process list|restart|wait` against an in-memory control
 * plane, with a stand-in for the run that holds the session's lease: it
 * reports its processes and reads restarts from its session stream, as
 * `local run --session` does.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import {
  CONTROL_PLANE_PREFIX,
  createLocalControlPlane,
} from "../../../src/commands/local/control-plane.js";
import { processRoute } from "../../../src/commands/local/process.js";
import { LOCAL_PROCESS_COMMAND_EVENT } from "../../../src/commands/local/viewer-protocol.js";
import {
  CliError,
  EXIT,
  ResolutionError,
  ValidationError,
} from "../../../src/lib/errors.js";
import type { LocalProcess } from "../../../src/output-schemas/local.js";

const CONTROL_TOKEN = "control-token";
const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });

// Send control requests to an in-memory control plane instead of a daemon.
vi.mock("../../../src/commands/local/daemon.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ensureLocalDaemon: () => Promise.resolve({ token: CONTROL_TOKEN }),
  requestLocalDaemon: (_state: unknown, path: string, init: RequestInit = {}) =>
    plane.app.request(`${CONTROL_PLANE_PREFIX}${path}`, {
      ...init,
      headers: {
        ...(init.headers as Record<string, string> | undefined),
        Authorization: `Bearer ${CONTROL_TOKEN}`,
      },
    }),
}));

type Func = (this: unknown, flags: object, ...parts: string[]) => Promise<void>;

/** Run a `local process` subcommand with --json; returns its JSON or error. */
async function run(
  name: string,
  flags: object,
  ...parts: string[]
): Promise<{ json: unknown; error: unknown }> {
  const command = processRoute.getRoutingTargetForInput(name);
  if (!command || !("loader" in command)) {
    throw new Error(`expected the ${name} command`);
  }
  const func = (await command.loader()) as unknown as Func;
  let stdout = "";
  const context = {
    stdout: {
      write: vi.fn((chunk: string) => {
        stdout += chunk;
        return true;
      }),
    },
    stderr: { write: vi.fn(() => true) },
    cwd: "/tmp",
  };
  const error = await func
    .call(context, { json: true, ...flags }, ...parts)
    .then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
  return { json: stdout ? JSON.parse(stdout) : undefined, error };
}

/** A process as a run reports it. */
function proc(name: string, changes: Partial<LocalProcess> = {}): LocalProcess {
  return {
    name,
    command: `node ${name}.js`,
    state: "running",
    pid: 100,
    startedAt: Date.now(),
    restarts: 0,
    ...changes,
  };
}

/** Stand in for a `local run --session` that holds a lease on `label`. */
function fakeRun(label: string) {
  const { session, leaseId } = plane.sessionStore.acquire({
    label,
    cwd: "/app",
  });
  const report = async (processes: LocalProcess[]) => {
    const response = await plane.app.request(
      `${CONTROL_PLANE_PREFIX}/sessions/${session.id}/processes`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${CONTROL_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ leaseId, processes }),
      },
    );
    expect(response.status).toBe(204);
  };
  const abort = new AbortController();
  let streamReader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  /** Open the run's session stream and pass each command to `onCommand`. */
  const listen = async (onCommand: (command: unknown) => void) => {
    const response = await plane.app.request(
      `/stream/${session.id}?lease=${leaseId}`,
      { signal: abort.signal },
    );
    const reader = response.body?.getReader();
    streamReader = reader;
    const decoder = new TextDecoder();
    let buffered = "";
    void (async () => {
      for (;;) {
        // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
        const chunk = await reader?.read().catch(() => undefined);
        if (!chunk || chunk.done) return;
        buffered += decoder.decode(chunk.value, { stream: true });
        const frames = buffered.split("\n\n");
        buffered = frames.pop() ?? "";
        for (const frame of frames) {
          if (frame.includes(`event: ${LOCAL_PROCESS_COMMAND_EVENT}`)) {
            const data = /^data: (.*)$/m.exec(frame)?.[1] ?? "null";
            onCommand(JSON.parse(data));
          }
        }
      }
    })();
  };
  /** Send an envelope as the process `name` would. */
  const send = async (name: string, item: string, payload: object) => {
    const response = await plane.app.request(
      `/stream/${session.id}/process/${name}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-sentry-envelope" },
        body: `{}\n${JSON.stringify({ type: item })}\n${JSON.stringify(payload)}`,
      },
    );
    expect(response.status).toBe(200);
  };
  return {
    session,
    report,
    listen,
    send,
    /** Lose the session stream, as a killed run does, keeping the lease. */
    disconnect: () => streamReader?.cancel(),
    stop: () => {
      abort.abort();
      plane.sessionStore.release(session.id, leaseId);
    },
  };
}

describe("local process", () => {
  const runs: { stop: () => void }[] = [];
  const start = (label: string) => {
    const fake = fakeRun(label);
    runs.push(fake);
    return fake;
  };
  afterEach(() => {
    for (const fake of runs.splice(0)) fake.stop();
  });

  test("list shows each process with when it last sent telemetry, not housekeeping", async () => {
    const fake = start("list-app");
    await fake.report([proc("api"), proc("web")]);
    await fake.send("api", "event", { message: "boom" });
    await fake.send("web", "client_report", { discarded_events: [] });

    const { json, error } = await run("list", {}, "list-app");
    expect(error).toBeUndefined();
    const { processes } = json as { processes: Record<string, unknown>[] };
    expect(processes.map(({ name }) => name)).toEqual(["api", "web"]);
    expect(processes[0]?.["lastTelemetryAt"]).toEqual(expect.any(Number));
    expect(processes[1]).not.toHaveProperty("lastTelemetryAt");
    // The process paths still capture into the session.
    expect(
      plane.sessionStore.getBuffer(fake.session.id).read({ all: true }),
    ).toHaveLength(2);
  });

  test("restart passes the restart to the run and returns once the new process runs", async () => {
    const fake = start("restart-app");
    await fake.report([proc("api"), proc("web")]);
    const commands: unknown[] = [];
    await fake.listen((command) => {
      commands.push(command);
      void fake.report([proc("api", { restarts: 1, pid: 101 }), proc("web")]);
    });

    const { json, error } = await run("restart", {}, "restart-app", "api");
    expect(error).toBeUndefined();
    expect(commands).toEqual([{ action: "restart", name: "api" }]);
    expect(json).toMatchObject({ name: "api", state: "running", restarts: 1 });
  });

  test("restart of an exited process waits until the run takes the restart", async () => {
    const fake = start("exited-app");
    await fake.report([
      proc("api", { state: "exited", exitCode: 1, restarts: 1 }),
      proc("web"),
    ]);
    await fake.listen(() => {
      // The run reports the new process only after the old one stopped,
      // so `restart` first reads the old exit back.
      setTimeout(() => {
        void fake.report([proc("api", { restarts: 2 }), proc("web")]);
      }, 600);
    });

    const { json, error } = await run("restart", {}, "exited-app", "api");
    expect(error).toBeUndefined();
    expect(json).toMatchObject({ name: "api", state: "running", restarts: 2 });
  });

  test("a run that replaces a disconnected one takes over its process names", async () => {
    const old = start("replaced-app");
    await old.report([proc("api", { pid: 100 })]);
    await old.listen(() => {
      throw new Error("the disconnected run got the restart");
    });
    await old.disconnect();
    await new Promise((resolve) => setTimeout(resolve, 100));

    const replacement = start("replaced-app");
    expect(replacement.session.id).toBe(old.session.id);
    await replacement.report([proc("api", { pid: 200 })]);
    const commands: unknown[] = [];
    await replacement.listen((command) => {
      commands.push(command);
      void replacement.report([proc("api", { pid: 201, restarts: 1 })]);
    });

    const listed = await run("list", {}, "replaced-app");
    expect(listed.json).toMatchObject({
      processes: [{ name: "api", pid: 200 }],
    });
    const restarted = await run("restart", {}, "replaced-app", "api");
    expect(restarted.error).toBeUndefined();
    expect(commands).toEqual([{ action: "restart", name: "api" }]);
  });

  test("restart says when the run can't take it right now", async () => {
    const fake = start("offline-app");
    await fake.report([proc("api")]);
    const { error } = await run("restart", {}, "offline-app");
    expect(error).toBeInstanceOf(CliError);
    expect((error as Error).message).toContain("not connected to the daemon");
  });

  test("restart needs a name when the session has several processes, and a name it has", async () => {
    const fake = start("names-app");
    await fake.report([proc("api"), proc("web")]);
    expect((await run("restart", {}, "names-app")).error).toBeInstanceOf(
      ValidationError,
    );
    const { error } = await run("restart", {}, "names-app", "worker");
    expect(error).toBeInstanceOf(ResolutionError);
    expect((error as Error).message).toContain("Its processes are api, web");
  });

  test("wait --event finds a run that starts later, and returns once its process sends telemetry", async () => {
    const waiting = run(
      "wait",
      { event: true, timeout: 10 },
      "late-app",
      "api",
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    const fake = start("late-app");
    await fake.report([proc("api", { startedAt: Date.now() - 1 })]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await fake.send("api", "transaction", { transaction: "GET /" });

    const { json, error } = await waiting;
    expect(error).toBeUndefined();
    expect(json).toMatchObject({ name: "api", state: "running" });
  });

  test("wait fails when the process exits, and times out with 124", async () => {
    const fake = start("crash-app");
    await fake.report([proc("api", { state: "exited", exitCode: 3 })]);
    const exited = await run("wait", { event: false }, "crash-app");
    expect((exited.error as Error).message).toContain(
      "Process api exited with code 3",
    );

    await fake.report([proc("api")]);
    const timedOut = await run(
      "wait",
      { event: true, timeout: 0.5 },
      "crash-app",
    );
    expect(timedOut.error).toMatchObject({ exitCode: EXIT.RUN_TIMEOUT });
  });
});
