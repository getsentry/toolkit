/** `sentry local tail` against an in-memory daemon. */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  CONTROL_PLANE_PREFIX,
  createLocalControlPlane,
} from "../../../src/commands/local/control-plane.js";
import { crashEvent } from "../../../src/commands/local/crash-error.js";
import { CAPTURED_OUTPUT_SDK_NAME } from "../../../src/commands/local/output-capture.js";
import { tailCommand } from "../../../src/commands/local/tail.js";
import { ResolutionError } from "../../../src/lib/errors.js";
import { stripAnsi } from "../../../src/lib/formatters/strip-ansi.js";
import { applyBoundPositionals } from "../../../src/lib/positional-parse.js";

const CONTROL_TOKEN = "control-token";
let plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });

// Send control requests to an in-memory control plane instead of a daemon.
vi.mock("../../../src/commands/local/daemon.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ensureLocalDaemon: () => Promise.resolve({ token: CONTROL_TOKEN }),
  requestLocalDaemon: (_state: unknown, path: string, init: RequestInit = {}) =>
    plane.app.request(`${CONTROL_PLANE_PREFIX}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${CONTROL_TOKEN}` },
    }),
}));

beforeEach(() => {
  plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
  vi.spyOn(globalThis, "fetch").mockImplementation((url, init) =>
    Promise.resolve(plane.app.request(url as string, init)),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function send(
  session: string,
  header: object,
  type: string,
  payload: object,
): Promise<void> {
  const response = await plane.app.request(`/stream/${session}`, {
    method: "POST",
    body: [header, { type }, payload].map((l) => JSON.stringify(l)).join("\n"),
  });
  expect(response.status).toBe(200);
}

const printed = (session: string, body: string, process = "1") =>
  send(session, { sdk: { name: CAPTURED_OUTPUT_SDK_NAME } }, "log", {
    items: [
      {
        timestamp: 1,
        level: "info",
        body,
        attributes: { "service.name": { value: process, type: "string" } },
      },
    ],
  });

const failed = (session: string, message: string) =>
  send(session, {}, "event", { level: "error", message, timestamp: 1 });

/** Start a tail; `output` grows as it prints. */
function startTail(flags: object, ...parts: string[]) {
  const tail = { output: "", done: Promise.resolve() };
  const context = {
    stdout: {
      write: (chunk: string) => {
        tail.output += stripAnsi(chunk);
        return true;
      },
    },
    stderr: { write: () => true },
    cwd: "/tmp",
  };
  const command = tailCommand as unknown as {
    loader: () => Promise<
      (this: unknown, flags: object, ...args: string[]) => Promise<void>
    >;
    parameters: { positional?: unknown };
  };
  const args = applyBoundPositionals(
    parts,
    command.parameters.positional,
    context,
  ) as string[];
  tail.done = command
    .loader()
    .then((func) =>
      func.call(context, { once: false, json: false, ...flags }, ...args),
    );
  return tail;
}

describe("sentry local tail", () => {
  test("shows what a closed session holds, app output included, and exits", async () => {
    const { id } = plane.sessionStore.create({ label: "web", cwd: "/web" });
    await printed(id, "listening on 3000");
    await failed(id, "checkout failed");
    plane.sessionStore.close(id);

    const tail = startTail({}, "web");
    await tail.done;
    const lines = tail.output.trimEnd().split("\n");
    expect(lines).toEqual([
      "listening on 3000",
      expect.stringContaining("checkout failed"),
    ]);
    // Unlike `local serve --session web`, which would start an empty one.
    expect(plane.sessionStore.list()).toHaveLength(1);
  });

  test("follows an open session until it closes", async () => {
    const { id } = plane.sessionStore.create({ label: "web", cwd: "/web" });
    await printed(id, "before");
    const tail = startTail({}, "web");
    await expect.poll(() => tail.output).toBe("before\n");
    await printed(id, "after");
    await expect.poll(() => tail.output).toBe("before\nafter\n");
    plane.sessionStore.close(id);
    await tail.done;
  });

  test("--once stops after what an open session holds", async () => {
    const { id } = plane.sessionStore.create({ label: "web", cwd: "/web" });
    await printed(id, "before");
    const tail = startTail({ once: true }, "web");
    await tail.done;
    expect(tail.output).toBe("before\n");
    expect(plane.sessionStore.resolve(id).state).toBe("open");
  });

  test("filters, and prints JSON records", async () => {
    const { id } = plane.sessionStore.create({ label: "web", cwd: "/web" });
    await printed(id, "before");
    await failed(id, "checkout failed");
    const errors = startTail({ once: true, filter: ["error"] }, "web");
    await errors.done;
    expect(errors.output).toContain("checkout failed");
    expect(errors.output).not.toContain("before");

    const json = startTail({ once: true, json: true }, "web");
    await json.done;
    expect(json.output).toContain('"message":"before"');
  });

  test("shows a crash as one line, because its output is already there", async () => {
    const { id } = plane.sessionStore.create({ label: "web", cwd: "/web" });
    await printed(id, "Error: boom");
    await send(id, { sdk: { name: CAPTURED_OUTPUT_SDK_NAME } }, "event", {
      ...crashEvent("web exited with code 1", ["Error: boom", "    at a"], 1),
    });
    const tail = startTail({ once: true }, "web");
    await tail.done;
    expect(tail.output).toMatch(
      /^Error: boom\n.*web exited with code 1: Error: boom\n$/,
    );
  });

  test("fails for a session that doesn't exist, and creates none", async () => {
    await expect(startTail({}, "nope").done).rejects.toBeInstanceOf(
      ResolutionError,
    );
    expect(plane.sessionStore.list()).toEqual([]);
  });
});
