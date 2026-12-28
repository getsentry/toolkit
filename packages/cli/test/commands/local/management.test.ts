import { afterEach, describe, expect, test, vi } from "vitest";
import {
  CONTROL_PLANE_PREFIX,
  createLocalControlPlane,
} from "../../../src/commands/local/control-plane.js";
import {
  envelopeRoute,
  sessionRoute,
} from "../../../src/commands/local/management.js";
import { classifySilenced } from "../../../src/lib/error-reporting.js";
import { CliError, EXIT, ResolutionError } from "../../../src/lib/errors.js";
import { logger } from "../../../src/lib/logger.js";
import { applyBoundPositionals } from "../../../src/lib/positional-parse.js";

const CONTROL_TOKEN = "control-token";
const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
/** Replaces the control plane's answer, as a daemon from an older CLI would. */
let daemonResponse: Response | undefined;

// Send control requests to an in-memory control plane instead of a daemon.
vi.mock("../../../src/commands/local/daemon.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ensureLocalDaemon: () => Promise.resolve({ token: CONTROL_TOKEN }),
  requestLocalDaemon: (_state: unknown, path: string, init: RequestInit = {}) =>
    daemonResponse ??
    plane.app.request(`${CONTROL_PLANE_PREFIX}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${CONTROL_TOKEN}` },
    }),
}));

type ViewFunc = (
  this: unknown,
  flags: object,
  ...parts: string[]
) => Promise<void>;

/** Run a `local` subcommand and return what it printed or threw. */
async function runCommand(
  route: typeof sessionRoute,
  name: string,
  json: boolean,
  ...parts: string[]
): Promise<{ stdout: string; error: unknown }> {
  const command = route.getRoutingTargetForInput(name);
  if (!command || !("loader" in command)) {
    throw new Error(`expected the ${name} command`);
  }
  const func = (await command.loader()) as unknown as ViewFunc;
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
  const args = applyBoundPositionals(parts, positional, context) as string[];
  const error = await func.call(context, { json }, ...args).then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  return { stdout, error };
}

/** Run a `local` subcommand with `--json` and return what it throws. */
async function commandError(
  route: typeof sessionRoute,
  name: string,
  ...parts: string[]
): Promise<unknown> {
  return (await runCommand(route, name, true, ...parts)).error;
}

/** Send an event envelope with this event ID into a session. */
async function ingestEvent(
  sessionId: string,
  eventId: string,
  message: string,
): Promise<void> {
  const response = await plane.app.request(`/stream/${sessionId}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-sentry-envelope" },
    body: `${JSON.stringify({ event_id: eventId })}\n{"type":"event"}\n${JSON.stringify({ event_id: eventId, level: "error", message })}`,
  });
  expect(response.status).toBe(200);
}

/** Run `local session view` and return what it throws. */
function viewError(reference: string): Promise<unknown> {
  return commandError(sessionRoute, "view", reference);
}

const OLD_DAEMON_MESSAGE =
  'Local session name "spike" is ambiguous; use its session ID.';

describe("local session view", () => {
  afterEach(() => {
    daemonResponse = undefined;
  });

  test("uses the newest open session for a reused name and notes the others", async () => {
    const closed = plane.sessionStore.create({ label: "reused", cwd: "/old" });
    plane.sessionStore.close(closed.id);
    const older = plane.sessionStore.create({ label: "reused", cwd: "/one" });
    const newer = plane.sessionStore.create({ label: "reused", cwd: "/two" });
    await ingestEvent(older.id, "a".repeat(32), "older run");
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const listed = await runCommand(envelopeRoute, "list", true, "reused");
      expect(listed.error).toBeUndefined();
      expect(JSON.parse(listed.stdout)).toEqual({ envelopes: [] });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        `2 open sessions share that name; using the newest, ${newer.id}. Pass a session ID to use another: ${older.id} (open, started 0m ago).`,
      );

      warn.mockClear();
      const viewed = await runCommand(sessionRoute, "view", true, newer.id);
      expect(JSON.parse(viewed.stdout)).toMatchObject({ id: newer.id });
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  test("refuses to close a name that several open sessions share and lists their state and age", async () => {
    const older = plane.sessionStore.create({ label: "shared", cwd: "/one" });
    const newer = plane.sessionStore.create({ label: "shared", cwd: "/two" });

    const error = await commandError(sessionRoute, "close", "shared");

    expect(error).toBeInstanceOf(ResolutionError);
    const { message } = error as ResolutionError;
    expect(message).toMatch(
      /^Local session name "shared" matches more than one session\./,
    );
    expect(message).toContain(
      `Use session ID ${newer.id} (open, started 0m ago)`,
    );
    expect(message).toContain(
      `Use session ID ${older.id} (open, started 0m ago)`,
    );
    expect(classifySilenced(error)).toBe("user_input_error");
    expect(plane.sessionStore.resolve(newer.id).state).toBe("open");
    expect(plane.sessionStore.resolve(older.id).state).toBe("open");
  });

  test("notes the chosen session once, even when the lookup fails", async () => {
    const older = plane.sessionStore.create({ label: "noted", cwd: "/one" });
    const newer = plane.sessionStore.create({ label: "noted", cwd: "/two" });
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const missing = await commandError(
        envelopeRoute,
        "view",
        "noted",
        "deadbeef",
      );
      expect(missing).toBeInstanceOf(ResolutionError);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]?.[0]).toContain(
        `using the newest, ${newer.id}. Pass a session ID to use another: ${older.id}`,
      );
    } finally {
      warn.mockRestore();
    }
  });

  test("counts the open sessions it does not name", async () => {
    const sessions = Array.from({ length: 8 }, () =>
      plane.sessionStore.create({ label: "crowd", cwd: "/crowd" }),
    );
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      await runCommand(sessionRoute, "view", true, "crowd");
      expect(warn).toHaveBeenCalledTimes(1);
      const note = String(warn.mock.calls[0]?.[0]);
      expect(note).toMatch(
        new RegExp(
          `^8 open sessions share that name; using the newest, ${sessions.at(-1)?.id}\\.`,
        ),
      );
      expect(note).toMatch(/\(open, started 0m ago\) and 2 more\.$/);
    } finally {
      warn.mockRestore();
    }
  });

  test("reports an older daemon's shared-name 409 as a user error that lists the IDs", async () => {
    daemonResponse = Response.json(
      {
        error: OLD_DAEMON_MESSAGE,
        code: "ambiguous_session",
        reference: "spike",
        sessionIds: ["one", "two"],
      },
      { status: 409 },
    );

    const error = await viewError("spike");

    expect(error).toBeInstanceOf(ResolutionError);
    const { message } = error as ResolutionError;
    expect(message).toMatch(
      /^Local session name "spike" matches more than one session\./,
    );
    expect(message).not.toContain("HTTP 409");
    expect(message).toContain("Use session ID one");
    expect(message).toContain("Use session ID two");
    expect(classifySilenced(error)).toBe("user_input_error");
  });

  test.each([
    ["an older daemon's 409", { error: OLD_DAEMON_MESSAGE }],
    [
      "a 409 whose reference is not a string",
      {
        error: OLD_DAEMON_MESSAGE,
        code: "ambiguous_session",
        reference: 42,
        sessionIds: ["one"],
      },
    ],
  ])("keeps reporting %s as a CLI error", async (_label, body) => {
    daemonResponse = Response.json(body, { status: 409 });

    const error = await viewError("spike");

    expect(error).toBeInstanceOf(CliError);
    expect(error).not.toBeInstanceOf(ResolutionError);
    expect((error as CliError).exitCode).toBe(1);
    expect((error as CliError).message).toContain("HTTP 409");
    expect(classifySilenced(error)).toBeNull();
  });
});

describe("missing Local sessions and telemetry", () => {
  /** Assert a not-found user error that suggests a follow-up command. */
  function expectNotFound(error: unknown, headline: string, hint: string) {
    expect(error).toBeInstanceOf(ResolutionError);
    const { message, exitCode } = error as ResolutionError;
    expect(message.split("\n")[0]).toBe(headline);
    expect(message).toContain(hint);
    expect(message).not.toContain("HTTP 404");
    expect(exitCode).toBe(EXIT.RESOLUTION);
    expect(classifySilenced(error)).toBe("user_input_error");
  }

  test("an evicted or unknown envelope ID is not found in its session", async () => {
    plane.sessionStore.create({ label: "web", cwd: "/web" });

    expectNotFound(
      await commandError(envelopeRoute, "view", "web", "deadbeef"),
      'Local envelope "deadbeef" not found in session "web".',
      "local envelope list web",
    );
  });

  test("an unknown session is reported before the envelope ID", async () => {
    expectNotFound(
      await commandError(envelopeRoute, "view", "ghost", "deadbeef"),
      'Local session "ghost" not found.',
      "local session list",
    );
    expectNotFound(
      await commandError(envelopeRoute, "list", "ghost"),
      'Local session "ghost" not found.',
      "local session list",
    );
    expectNotFound(
      await viewError("ghost"),
      'Local session "ghost" not found.',
      "local session list",
    );
  });
});

/** Matches a table row that starts with these cells, padded to column width. */
function tableRow(...cells: string[]): RegExp {
  const escaped = cells.map((cell) =>
    cell.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  );
  return new RegExp(`│ ${escaped.join(" +│ ")} +│`);
}

describe("local list commands", () => {
  test("print tables for people and leave --json output unchanged", async () => {
    const session = plane.sessionStore.create({
      label: "tables",
      cwd: "/work/tables",
    });
    const eventId = "0123456789abcdef0123456789abcdef";
    await ingestEvent(session.id, eventId, "table event");

    const sessions = await runCommand(sessionRoute, "list", false);
    expect(sessions.error).toBeUndefined();
    expect(sessions.stdout).not.toContain("{");
    expect(sessions.stdout).toMatch(tableRow("ID", "NAME", "STATE"));
    expect(sessions.stdout).toMatch(tableRow(session.id, "tables", "open"));
    expect(sessions.stdout).toContain("DIRECTORY");

    const envelopes = await runCommand(envelopeRoute, "list", false, "tables");
    expect(envelopes.error).toBeUndefined();
    expect(envelopes.stdout).not.toContain("{");
    expect(envelopes.stdout).toMatch(tableRow("ID", "ITEMS"));
    expect(envelopes.stdout).toMatch(/│ event +│/);

    await Promise.all(
      (
        [
          [sessionRoute, [], "/sessions"],
          [envelopeRoute, ["tables"], `/sessions/${session.id}/envelopes`],
        ] as const
      ).map(async ([route, parts, path]) => {
        const json = await runCommand(route, "list", true, ...parts);
        const direct = await plane.app.request(
          `${CONTROL_PLANE_PREFIX}${path}`,
          {
            headers: { Authorization: `Bearer ${CONTROL_TOKEN}` },
          },
        );
        expect(JSON.parse(json.stdout)).toEqual(await direct.json());
      }),
    );
  });

  test("say when a session has nothing to list", async () => {
    plane.sessionStore.create({ label: "empty-list", cwd: "/work/empty" });

    expect(
      (await runCommand(envelopeRoute, "list", false, "empty-list")).stdout,
    ).toBe("No envelopes found.\n");
  });
});
