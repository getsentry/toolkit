/**
 * `sentry local session restart` and `view` against an in-memory control
 * plane, with a stand-in for the run that holds the session's lease: it
 * reports its processes and reads restarts from its session stream, as
 * `local run --session` does.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import {
  CONTROL_PLANE_PREFIX,
  createLocalControlPlane,
} from "../../../src/commands/local/control-plane.js";
import { sessionRoute } from "../../../src/commands/local/management.js";
import { LOCAL_PROCESS_COMMAND_EVENT } from "../../../src/commands/local/viewer-protocol.js";
import { CliError, ResolutionError } from "../../../src/lib/errors.js";
import { applyBoundPositionals } from "../../../src/lib/positional-parse.js";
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

type Func = (this: unknown, flags: object, ...args: unknown[]) => Promise<void>;

/** Run a `local session` subcommand with --json; returns its JSON or error. */
async function run(
  name: string,
  flags: object,
  ...parts: string[]
): Promise<{ json: unknown; error: unknown }> {
  const command = sessionRoute.getRoutingTargetForInput(name);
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
  const { positional } = (command as { parameters: { positional?: unknown } })
    .parameters;
  const error = await func
    .call(
      context,
      { json: true, ...flags },
      ...applyBoundPositionals(parts, positional, context),
    )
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
  return {
    session,
    report,
    listen,
    /** Lose the session stream, as a killed run does, keeping the lease. */
    disconnect: () => streamReader?.cancel(),
    stop: () => {
      abort.abort();
      plane.sessionStore.release(session.id, leaseId);
    },
  };
}

describe("local session restart", () => {
  const runs: { stop: () => void }[] = [];
  const start = (label: string) => {
    const fake = fakeRun(label);
    runs.push(fake);
    return fake;
  };
  afterEach(() => {
    for (const fake of runs.splice(0)) fake.stop();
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
    expect(json).toMatchObject({
      processes: [{ name: "api", state: "running", restarts: 1 }],
    });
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
    expect(json).toMatchObject({
      processes: [{ name: "api", state: "running", restarts: 2 }],
    });
  });

  test("a process that exits on restart gets a hint with the session quoted", async () => {
    const fake = start("my app");
    await fake.report([proc("api"), proc("web")]);
    await fake.listen(() => {
      void fake.report([
        proc("api", { state: "exited", exitCode: 1, restarts: 1 }),
        proc("web"),
      ]);
    });

    const { error } = await run("restart", {}, "my app", "api");
    expect((error as Error).message).toContain(
      "local session restart 'my app' api",
    );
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

    expect(plane.sessionStore.listProcesses("replaced-app")).toMatchObject([
      { name: "api", pid: 200 },
    ]);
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

  test("restart with no process names restarts every process and keeps the session", async () => {
    const fake = start("all-app");
    await fake.report([proc("api"), proc("web")]);
    const restarted = new Set<string>();
    await fake.listen((command) => {
      restarted.add((command as { name: string }).name);
      void fake.report(
        ["api", "web"].map((name) =>
          proc(name, { restarts: restarted.has(name) ? 1 : 0 }),
        ),
      );
    });

    const { json, error } = await run("restart", {}, "all-app");
    expect(error).toBeUndefined();
    expect([...restarted].sort()).toEqual(["api", "web"]);
    expect(json).toMatchObject({
      processes: [
        { name: "api", restarts: 1 },
        { name: "web", restarts: 1 },
      ],
    });
    expect(plane.sessionStore.listProcesses("all-app")).toHaveLength(2);
  });

  test("restart takes a quoted session name with spaces, then process names", async () => {
    const fake = start("my app");
    await fake.report([proc("api"), proc("web")]);
    const commands: unknown[] = [];
    await fake.listen((command) => {
      commands.push(command);
      void fake.report([proc("api", { restarts: 1 }), proc("web")]);
    });

    const { error } = await run("restart", {}, "my app", "api");
    expect(error).toBeUndefined();
    expect(commands).toEqual([{ action: "restart", name: "api" }]);
  });

  test("session view lists the processes the session's runs report", async () => {
    const fake = start("view-app");
    await fake.report([proc("api", { restarts: 1 }), proc("web")]);
    const { json, error } = await run("view", {}, "view-app");
    expect(error).toBeUndefined();
    expect(json).toMatchObject({
      label: "view-app",
      processes: [
        { name: "api", state: "running", restarts: 1 },
        { name: "web", state: "running", restarts: 0 },
      ],
    });
  });

  test("restart names the processes a session has when one is missing", async () => {
    const fake = start("names-app");
    await fake.report([proc("api"), proc("web")]);
    const { error } = await run("restart", {}, "names-app", "worker");
    expect(error).toBeInstanceOf(ResolutionError);
    expect((error as Error).message).toContain("Its processes are api, web");
  });
});
