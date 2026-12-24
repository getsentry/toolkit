import { afterEach, describe, expect, test, vi } from "vitest";
import {
  CONTROL_PLANE_PREFIX,
  createLocalControlPlane,
} from "../../../src/commands/local/control-plane.js";
import {
  envelopeRoute,
  eventRoute,
  logRoute,
  sessionRoute,
  traceRoute,
} from "../../../src/commands/local/management.js";
import { classifySilenced } from "../../../src/lib/error-reporting.js";
import { CliError, EXIT, ResolutionError } from "../../../src/lib/errors.js";
import { logger } from "../../../src/lib/logger.js";
import { applyBoundPositionals } from "../../../src/lib/positional-parse.js";

const CONTROL_TOKEN = "control-token";
const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
/** Replaces the control plane's answer, as a daemon from an older CLI would. */
let daemonResponse: Response | undefined;
/** Paths that answer 404, as on a daemon from before they existed. */
let missingRoutes: RegExp | undefined;

// Send control requests to an in-memory control plane instead of a daemon.
vi.mock("../../../src/commands/local/daemon.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ensureLocalDaemon: () => Promise.resolve({ token: CONTROL_TOKEN }),
  requestLocalDaemon: (_state: unknown, path: string, init: RequestInit = {}) =>
    daemonResponse ??
    (missingRoutes?.test(path)
      ? new Response(null, { status: 404 })
      : undefined) ??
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

/** Send one replay segment envelope; its event ID is `<replayId>:<segmentId>`. */
async function ingestReplaySegment(
  sessionId: string,
  replayId: string,
  segmentId: number,
): Promise<void> {
  const response = await plane.app.request(`/stream/${sessionId}`, {
    method: "POST",
    body: [
      { event_id: replayId },
      { type: "replay_event" },
      {
        type: "replay_event",
        replay_id: replayId,
        event_id: replayId,
        segment_id: segmentId,
      },
    ]
      .map((line) => JSON.stringify(line))
      .join("\n"),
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
    await ingestEvent(newer.id, "b".repeat(32), "newer run");
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const listed = await runCommand(eventRoute, "list", true, "reused");
      expect(listed.error).toBeUndefined();
      const { events } = JSON.parse(listed.stdout) as {
        events: { eventId: string }[];
      };
      expect(events.map(({ eventId }) => eventId)).toEqual(["b".repeat(32)]);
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
    await ingestEvent(newer.id, `${"c".repeat(8)}1${"0".repeat(23)}`, "one");
    await ingestEvent(newer.id, `${"c".repeat(8)}2${"0".repeat(23)}`, "two");
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const ambiguous = await commandError(
        eventRoute,
        "view",
        "noted",
        "cccccccc",
      );
      expect(ambiguous).toBeInstanceOf(ResolutionError);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]?.[0]).toContain(
        `using the newest, ${newer.id}. Pass a session ID to use another: ${older.id}`,
      );

      const missing = await commandError(
        eventRoute,
        "view",
        "noted",
        "d".repeat(32),
      );
      expect(missing).toBeInstanceOf(ResolutionError);
      expect(warn).toHaveBeenCalledTimes(1);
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

  test("an evicted or unknown event ID is not found in its session", async () => {
    plane.sessionStore.create({ label: "web", cwd: "/web" });

    expectNotFound(
      await commandError(eventRoute, "view", "web", "deadbeef"),
      'Local event "deadbeef" not found in session "web".',
      "local event list web",
    );
    expectNotFound(
      await commandError(envelopeRoute, "view", "web", "deadbeef"),
      'Local envelope "deadbeef" not found in session "web".',
      "local envelope list web",
    );
  });

  test("an unknown session is reported before the event ID", async () => {
    expectNotFound(
      await commandError(eventRoute, "view", "ghost", "deadbeef"),
      'Local session "ghost" not found.',
      "local session list",
    );
    expectNotFound(
      await commandError(eventRoute, "list", "ghost"),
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

    const events = await runCommand(eventRoute, "list", false, "tables");
    expect(events.error).toBeUndefined();
    expect(events.stdout).not.toContain("{");
    expect(events.stdout).toMatch(tableRow("ID", "TYPE", "LEVEL", "TITLE"));
    expect(events.stdout).toMatch(tableRow("01234567", "message", "error"));
    expect(events.stdout).toContain("table event");
    expect(events.stdout).not.toContain(eventId);

    const envelopes = await runCommand(envelopeRoute, "list", false, "tables");
    expect(envelopes.error).toBeUndefined();
    expect(envelopes.stdout).not.toContain("{");
    expect(envelopes.stdout).toMatch(tableRow("ID", "ITEMS"));
    expect(envelopes.stdout).toMatch(/│ event +│/);

    await Promise.all(
      (
        [
          [sessionRoute, [], "/sessions"],
          [eventRoute, ["tables"], `/sessions/${session.id}/events`],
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

  test("event view draws the event for people instead of its JSON", async () => {
    const session = plane.sessionStore.create({
      label: "readable",
      cwd: "/work/readable",
    });
    const eventId = "fedcba9876543210fedcba9876543210";
    await ingestEvent(session.id, eventId, "readable event");

    const viewed = await runCommand(
      eventRoute,
      "view",
      false,
      "readable",
      eventId,
    );
    expect(viewed.error).toBeUndefined();
    expect(viewed.stdout).not.toContain('"envelope"');
    expect(viewed.stdout).toContain(`readable event (${eventId})`);
  });

  test("say when a session has nothing to list", async () => {
    plane.sessionStore.create({ label: "empty-list", cwd: "/work/empty" });

    expect(
      (await runCommand(eventRoute, "list", false, "empty-list")).stdout,
    ).toBe("No events found.\n");
    expect(
      (await runCommand(envelopeRoute, "list", false, "empty-list")).stdout,
    ).toBe("No envelopes found.\n");
  });
});

describe("local event view with an event ID prefix", () => {
  const first = "aaaaaaaa1111111111111111111111a1";
  const second = "aaaaaaaa2222222222222222222222a2";
  const third = "bbbbbbbb3333333333333333333333b3";

  test("opens the one event an 8+ character prefix matches", async () => {
    const session = plane.sessionStore.create({
      label: "prefix-one",
      cwd: "/work/prefix",
    });
    await ingestEvent(session.id, first, "first event");
    await ingestEvent(session.id, second, "second event");
    await ingestEvent(session.id, third, "third event");

    await Promise.all(
      (
        [
          ["bbbbbbbb", third],
          ["aaaaaaaa1", first],
          [second, second],
        ] as [string, string][]
      ).map(async ([reference, eventId]) => {
        const viewed = await runCommand(
          eventRoute,
          "view",
          true,
          "prefix-one",
          reference,
        );
        expect(viewed.error).toBeUndefined();
        expect(JSON.parse(viewed.stdout)).toMatchObject({ eventId });
      }),
    );

    const listed = await runCommand(eventRoute, "list", false, "prefix-one");
    expect(listed.stdout).toMatch(tableRow("aaaaaaaa1", "message"));
    expect(listed.stdout).toMatch(tableRow("aaaaaaaa2", "message"));
    expect(listed.stdout).toMatch(tableRow("bbbbbbbb", "message"));
  });

  test("names every match when a prefix fits more than one event", async () => {
    const session = plane.sessionStore.create({
      label: "prefix-many",
      cwd: "/work/prefix",
    });
    await ingestEvent(session.id, first, "first event");
    await ingestEvent(session.id, second, "second event");

    const error = await commandError(
      eventRoute,
      "view",
      "prefix-many",
      "aaaaaaaa",
    );

    expect(error).toBeInstanceOf(ResolutionError);
    const { message } = error as ResolutionError;
    expect(message.split("\n")[0]).toBe(
      'Local event ID "aaaaaaaa" matches more than one event in session "prefix-many".',
    );
    expect(message).toContain("local event list prefix-many");
    expect(message).toContain(`Use event ID ${first}`);
    expect(message).toContain(`Use event ID ${second}`);
    expect(message).not.toContain("HTTP 409");
    expect(classifySilenced(error)).toBe("user_input_error");
  });

  test("keeps replay segment keys whole next to prefix lookup", async () => {
    const session = plane.sessionStore.create({
      label: "prefix-replay",
      cwd: "/work/prefix",
    });
    const replayId = "cccccccc4444444444444444444444c4";
    for (const segmentId of [0, 1]) {
      // oxlint-disable-next-line no-await-in-loop -- ingests in order, so the session's order is known
      await ingestReplaySegment(session.id, replayId, segmentId);
    }

    const listed = await runCommand(eventRoute, "list", false, "prefix-replay");
    expect(listed.stdout).toContain(`${replayId}:0`);
    expect(listed.stdout).toContain(`${replayId}:1`);

    const viewed = await runCommand(
      eventRoute,
      "view",
      true,
      "prefix-replay",
      `${replayId}:1`,
    );
    expect(viewed.error).toBeUndefined();
    expect(JSON.parse(viewed.stdout)).toMatchObject({
      eventId: `${replayId}:1`,
    });

    const error = await commandError(
      eventRoute,
      "view",
      "prefix-replay",
      "cccccccc",
    );
    expect(error).toBeInstanceOf(ResolutionError);
    expect((error as ResolutionError).message).toContain(
      `Use event ID ${replayId}:0`,
    );
    expect((error as ResolutionError).message).toContain(
      `Use event ID ${replayId}:1`,
    );
  });

  test("opens the first segment for a bare replay ID", async () => {
    const session = plane.sessionStore.create({
      label: "bare-replay",
      cwd: "/work/prefix",
    });
    const replayId = "eeeeeeee5555555555555555555555e5";
    for (const segmentId of [1, 0]) {
      // oxlint-disable-next-line no-await-in-loop -- ingests in order, so the session's order is known
      await ingestReplaySegment(session.id, replayId, segmentId);
    }

    const viewed = await runCommand(
      eventRoute,
      "view",
      true,
      "bare-replay",
      replayId,
    );
    expect(viewed.error).toBeUndefined();
    expect(JSON.parse(viewed.stdout)).toMatchObject({
      eventId: `${replayId}:0`,
    });
  });

  test("matches an event ID or prefix typed in upper case", async () => {
    const session = plane.sessionStore.create({
      label: "prefix-case",
      cwd: "/work/prefix",
    });
    await ingestEvent(session.id, third, "third event");

    await Promise.all(
      [third.toUpperCase(), third.slice(0, 8).toUpperCase()].map(
        async (reference) => {
          const viewed = await runCommand(
            eventRoute,
            "view",
            true,
            "prefix-case",
            reference,
          );
          expect(viewed.error).toBeUndefined();
          expect(JSON.parse(viewed.stdout)).toMatchObject({ eventId: third });
        },
      ),
    );
  });

  test("lists at most 10 matches for an ambiguous prefix", async () => {
    const session = plane.sessionStore.create({
      label: "prefix-capped",
      cwd: "/work/prefix",
    });
    for (let index = 0; index < 12; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- ingests in order, so the session's order is known
      await ingestEvent(
        session.id,
        `dddddddd${index.toString(16).padStart(24, "0")}`,
        `event ${index}`,
      );
    }

    const error = await commandError(
      eventRoute,
      "view",
      "prefix-capped",
      "dddddddd",
    );
    expect(error).toBeInstanceOf(ResolutionError);
    const { message } = error as ResolutionError;
    expect(message.match(/Use event ID /g)).toHaveLength(10);
    expect(message).toContain("+2 more");
  });

  test("says a prefix needs 8 characters when a shorter one matches nothing", async () => {
    const session = plane.sessionStore.create({
      label: "prefix-short",
      cwd: "/work/prefix",
    });
    await ingestEvent(session.id, third, "third event");

    const error = await commandError(
      eventRoute,
      "view",
      "prefix-short",
      "bbbb",
    );

    expect(error).toBeInstanceOf(ResolutionError);
    const { message } = error as ResolutionError;
    expect(message.split("\n")[0]).toBe(
      'Local event "bbbb" not found in session "prefix-short".',
    );
    expect(message).toContain("at least 8 characters");
  });
});

describe("local trace commands", () => {
  afterEach(() => {
    missingRoutes = undefined;
  });

  test("view a trace by a prefix and draw its span tree", async () => {
    const session = plane.sessionStore.create({ label: "traces", cwd: "/t" });
    const traceId = "feedface0000000000000000000000aa";
    const response = await plane.app.request(`/stream/${session.id}`, {
      method: "POST",
      body: [
        { event_id: "t1" },
        { type: "transaction" },
        {
          type: "transaction",
          transaction: "GET /orders",
          start_timestamp: 1_700_000_000,
          timestamp: 1_700_000_001,
          contexts: {
            trace: { trace_id: traceId, span_id: "root", op: "http.server" },
          },
        },
      ]
        .map((line) => JSON.stringify(line))
        .join("\n"),
    });
    expect(response.status).toBe(200);

    const listed = await runCommand(traceRoute, "list", false, "traces");
    expect(listed.error).toBeUndefined();
    expect(listed.stdout).toContain("feedface");
    const viewed = await runCommand(
      traceRoute,
      "view",
      false,
      "traces",
      "feedface",
    );
    expect(viewed.error).toBeUndefined();
    expect(viewed.stdout).toContain("http.server — GET /orders");
  });

  test("say when a trace is not in the session, or the session is gone", async () => {
    plane.sessionStore.create({ label: "notrace", cwd: "/n" });
    const missing = await commandError(
      traceRoute,
      "view",
      "notrace",
      "deadbeef",
    );
    expect(missing).toBeInstanceOf(ResolutionError);
    expect((missing as Error).message).toContain(
      'Local trace "deadbeef" not found in session "notrace".',
    );
    const gone = await commandError(traceRoute, "list", "ghost");
    expect((gone as Error).message).toContain(
      'Local session "ghost" not found.',
    );
  });

  test("ask to restart a daemon too old to have trace routes", async () => {
    plane.sessionStore.create({ label: "olddaemon", cwd: "/o" });
    missingRoutes = /\/traces/;
    for (const error of [
      await commandError(traceRoute, "list", "olddaemon"),
      await commandError(traceRoute, "view", "olddaemon", "deadbeef"),
    ]) {
      expect(error).toBeInstanceOf(CliError);
      expect((error as Error).message).toContain("local daemon restart");
    }
  });
});

/** Send one log batch with these logs into a session. */
async function ingestLogs(
  sessionId: string,
  logs: Record<string, unknown>[],
): Promise<void> {
  const response = await plane.app.request(`/stream/${sessionId}`, {
    method: "POST",
    body: [{}, { type: "log", item_count: logs.length }, { items: logs }]
      .map((line) => JSON.stringify(line))
      .join("\n"),
  });
  expect(response.status).toBe(200);
}

/** Run a `local` list command with these flags and return its stdout. */
async function runList(
  route: typeof sessionRoute,
  flags: Record<string, unknown>,
  session: string | string[],
  hints: string[] = [],
): Promise<string> {
  const command = route.getRoutingTargetForInput("list");
  if (!command || !("loader" in command)) {
    throw new Error("expected the list command");
  }
  const func = (await command.loader()) as unknown as ViewFunc;
  let stdout = "";
  const context = {
    stdout: {
      write: (chunk: string) => {
        stdout += chunk;
        return true;
      },
    },
    stderr: { write: (chunk: string) => hints.push(chunk) > 0 },
    cwd: "/tmp",
  };
  const { positional } = (command as { parameters: { positional?: unknown } })
    .parameters;
  await func.call(
    context,
    { json: false, ...flags },
    ...(applyBoundPositionals(
      [session].flat(),
      positional,
      context,
    ) as string[]),
  );
  return stdout;
}

describe("local log list", () => {
  afterEach(() => {
    missingRoutes = undefined;
  });

  test("lists each log, filtered by level and cut to the newest", async () => {
    const session = plane.sessionStore.create({ label: "logs", cwd: "/l" });
    await ingestLogs(session.id, [
      { timestamp: 1_700_000_000, level: "info", body: "started" },
      { timestamp: 1_700_000_001, level: "warning", body: "slow lookup" },
      { timestamp: 1_700_000_002, level: "error", body: "lookup failed" },
      { timestamp: 1_700_000_003, level: "fatal", body: "giving up" },
    ]);

    const all = await runCommand(logRoute, "list", false, "logs");
    expect(all.error).toBeUndefined();
    expect(all.stdout).toMatch(tableRow("TIME", "LEVEL", "MESSAGE"));
    for (const body of ["started", "slow lookup", "lookup failed"]) {
      expect(all.stdout).toContain(body);
    }

    const json = await runList(
      logRoute,
      { json: true, level: "warn", limit: 2 },
      "logs",
    );
    // warning, error, and fatal match; --limit 2 leaves out the oldest.
    expect(JSON.parse(json)).toEqual({
      logs: [
        { timestamp: 1_700_000_002, level: "error", body: "lookup failed" },
        { timestamp: 1_700_000_003, level: "fatal", body: "giving up" },
      ],
      hasMore: true,
    });
    expect(
      JSON.parse(
        await runList(
          logRoute,
          { json: true, level: "error", limit: 2 },
          "logs",
        ),
      ),
    ).toMatchObject({ hasMore: false });
  });

  test("keeps the named processes' logs, whichever URL their SDK built", async () => {
    const session = plane.sessionStore.create({ label: "procs", cwd: "/p" });
    const send = async (path: string, timestamp: number, body: string) => {
      const response = await plane.app.request(`/stream/${session.id}${path}`, {
        method: "POST",
        body: [
          {},
          { type: "log", item_count: 1 },
          { items: [{ timestamp, level: "info", body }] },
        ]
          .map((line) => JSON.stringify(line))
          .join("\n"),
      });
      expect(response.status).toBe(200);
    };
    await send("/process/api", 1, "api spotlight");
    await send("/process/api/api/0/envelope/", 2, "api dsn");
    await send("/process/web", 3, "web log");
    await send("", 4, "unnamed log");

    const all = await runList(logRoute, {}, "procs");
    expect(all).toMatch(tableRow("TIME", "LEVEL", "PROCESS", "MESSAGE"));

    const api = JSON.parse(
      await runList(logRoute, { json: true }, ["procs", "api"]),
    ) as { logs: unknown[] };
    expect(api.logs).toEqual([
      { timestamp: 1, level: "info", body: "api spotlight", process: "api" },
      { timestamp: 2, level: "info", body: "api dsn", process: "api" },
    ]);
    const table = await runList(logRoute, {}, ["procs", "api"]);
    expect(table).not.toContain("PROCESS");
    expect(table).not.toContain("web log");
    const both = await runList(logRoute, {}, ["procs", "api", "web"]);
    expect(both).toContain("PROCESS");
    expect(both).toContain("web log");
    expect(both).not.toContain("unnamed log");

    const hints: string[] = [];
    const missing = await runList(logRoute, {}, ["procs", "worker"], hints);
    expect(missing).toContain("No logs found.");
    expect(hints.join("")).toContain(
      "No logs from worker. These processes sent logs: api, web.",
    );
    // A name that sent nothing is named even when the others did send logs.
    hints.length = 0;
    const partial = await runList(
      logRoute,
      { limit: 1 },
      ["procs", "api", "worker"],
      hints,
    );
    expect(partial).toContain("api dsn");
    expect(hints.join("")).toContain("No logs from worker.");
    expect(hints.join("")).toContain("Showing the newest 1 of 2 logs.");
  });

  test("keeps the named process's logs from an OpenTelemetry exporter", async () => {
    const session = plane.sessionStore.create({ label: "otel", cwd: "/o" });
    const send = async (name: string, body: string) => {
      const response = await plane.app.request(
        `/stream/${session.id}/process/${name}/v1/logs`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            resourceLogs: [
              {
                scopeLogs: [
                  {
                    logRecords: [
                      {
                        timeUnixNano: "1700000000000000000",
                        severityNumber: 9,
                        body: { stringValue: body },
                      },
                    ],
                  },
                ],
              },
            ],
          }),
        },
      );
      expect(response.status).toBe(200);
    };
    await send("api", "api otlp");
    await send("web", "web otlp");

    const api = JSON.parse(
      await runList(logRoute, { json: true }, ["otel", "api"]),
    ) as { logs: unknown[] };
    expect(api.logs).toEqual([
      expect.objectContaining({
        level: "info",
        body: "api otlp",
        process: "api",
      }),
    ]);
  });

  test("keeps TRACE prefixes unique among traces that have no logs", async () => {
    const session = plane.sessionStore.create({
      label: "logtraces",
      cwd: "/t",
    });
    const quiet = "abcdef0123aaaaaaaaaaaaaaaaaaaaaa";
    const noisy = "abcdef0123bbbbbbbbbbbbbbbbbbbbbb";
    const response = await plane.app.request(`/stream/${session.id}`, {
      method: "POST",
      body: [
        { event_id: "e".repeat(32) },
        { type: "event" },
        {
          event_id: "e".repeat(32),
          level: "error",
          message: "boom",
          contexts: { trace: { trace_id: quiet, span_id: "1".repeat(16) } },
        },
      ]
        .map((line) => JSON.stringify(line))
        .join("\n"),
    });
    expect(response.status).toBe(200);
    await ingestLogs(session.id, [
      { timestamp: 1, level: "info", body: "hello", trace_id: noisy },
    ]);

    const table = await runList(logRoute, {}, "logtraces");
    // Alone, the log's trace would show as abcdef01, which `trace view`
    // can't open while the error's trace is in the session.
    expect(table).toContain("abcdef0123b");
  });

  test("asks to restart a daemon too old to have the logs route", async () => {
    plane.sessionStore.create({ label: "oldlogs", cwd: "/o" });
    missingRoutes = /\/logs/;
    const error = await commandError(logRoute, "list", "oldlogs");
    expect(error).toBeInstanceOf(CliError);
    expect((error as Error).message).toContain("cannot read logs");
    expect((error as Error).message).toContain("local daemon restart");
    expect(
      ((await commandError(logRoute, "list", "ghost")) as Error).message,
    ).toContain('Local session "ghost" not found.');
  });
});

describe("local event and trace list filters", () => {
  test("keep the events of a type and the newest N, with prefixes unique in the session", async () => {
    const session = plane.sessionStore.create({ label: "filters", cwd: "/f" });
    const first = "abcdef0123aaaaaaaaaaaaaaaaaaaaaa";
    const second = "abcdef0123bbbbbbbbbbbbbbbbbbbbbb";
    await ingestEvent(session.id, first, "first event");
    await ingestEvent(session.id, second, "second event");
    await ingestLogs(session.id, [{ timestamp: 1, body: "a log" }]);

    const table = await runList(
      eventRoute,
      { type: ["message"], limit: 1 },
      "filters",
    );
    expect(table).toContain("second event");
    expect(table).not.toContain("first event");
    expect(table).not.toContain("a log");
    // Alone, the second event would show as abcdef01, which `event view`
    // can't open while the first event is in the session.
    expect(table).toMatch(tableRow("abcdef0123b", "message"));

    const json = JSON.parse(
      await runList(eventRoute, { json: true, type: ["log"] }, "filters"),
    ) as { events: { type: string }[] };
    expect(Object.keys(json)).toEqual(["events"]);
    expect(json.events.map(({ type }) => type)).toEqual(["log"]);
  });

  test("keep what the named processes sent, and name who sent it", async () => {
    const session = plane.sessionStore.create({ label: "who", cwd: "/w" });
    const shared = "aaaaaaaa000000000000000000000001";
    const webOnly = "bbbbbbbb000000000000000000000002";
    const send = async (path: string, traceId: string, name: string) => {
      const response = await plane.app.request(`/stream/${session.id}${path}`, {
        method: "POST",
        body: [
          {},
          { type: "transaction" },
          {
            type: "transaction",
            transaction: name,
            start_timestamp: 1,
            timestamp: 2,
            contexts: { trace: { trace_id: traceId, span_id: name } },
          },
        ]
          .map((line) => JSON.stringify(line))
          .join("\n"),
      });
      expect(response.status).toBe(200);
    };
    await send("/process/web", shared, "GET /checkout");
    await send("/process/api", shared, "GET /price");
    await send("/process/web", webOnly, "GET /home");
    await send("", "cccccccc000000000000000000000003", "unnamed");

    const events = await runList(eventRoute, {}, "who");
    expect(events).toMatch(tableRow("TYPE", "LEVEL", "PROCESS", "TITLE"));
    const apiEvents = JSON.parse(
      await runList(eventRoute, { json: true }, ["who", "api"]),
    ) as { events: unknown[] };
    expect(apiEvents.events).toEqual([
      expect.objectContaining({ title: "GET /price", process: "api" }),
    ]);

    // A trace is listed for every process that took part in it, whole.
    const apiTraces = JSON.parse(
      await runList(traceRoute, { json: true }, ["who", "api"]),
    ) as { traces: unknown[] };
    expect(apiTraces.traces).toEqual([
      expect.objectContaining({
        traceId: shared,
        spanCount: 2,
        processes: ["api", "web"],
      }),
    ]);

    const hints: string[] = [];
    expect(await runList(eventRoute, {}, ["who", "worker"], hints)).toContain(
      "No events found.",
    );
    expect(await runList(traceRoute, {}, ["who", "worker"], hints)).toContain(
      "No traces found.",
    );
    expect(hints.join("")).toContain(
      "No events from worker. These processes sent events: web, api.",
    );
    expect(hints.join("")).toContain(
      "No traces from worker. These processes sent traces: api, web.",
    );
  });

  test.each([
    ["event", () => eventRoute],
    ["trace", () => traceRoute],
  ])(
    "%s list says to quote a session name with spaces",
    async (_name, route) => {
      plane.sessionStore.create({ label: "my app", cwd: "/m" });
      const error = await commandError(route(), "list", "my", "app");
      expect((error as Error).message).toContain(
        'Local session "my" not found',
      );
      expect((error as Error).message).toContain("quote it: 'my app'");
      expect(
        (await runCommand(route(), "list", true, "my app")).error,
      ).toBeUndefined();
    },
  );

  test.each([
    ["event", () => eventRoute],
    ["trace", () => traceRoute],
  ])(
    "%s view quotes a session name with spaces in the list command it suggests",
    async (name, route) => {
      const session = plane.sessionStore.create({ label: "my app", cwd: "/m" });
      await ingestEvent(session.id, "a".repeat(32), "an event");
      const error = await commandError(
        route(),
        "view",
        "my",
        "app",
        "b".repeat(32),
      );
      expect((error as Error).message).toContain(`local ${name} list 'my app'`);
    },
  );

  test("keep the newest N traces", async () => {
    const session = plane.sessionStore.create({ label: "traceN", cwd: "/t" });
    const traces = [
      ["1111111100000000000000000000aaaa", 1_700_000_000],
      ["2222222200000000000000000000bbbb", 1_700_000_100],
    ] as const;
    const responses = await Promise.all(
      traces.map(
        async ([traceId, start]) =>
          await plane.app.request(`/stream/${session.id}`, {
            method: "POST",
            body: [
              {},
              { type: "transaction" },
              {
                type: "transaction",
                transaction: `GET /${start}`,
                start_timestamp: start,
                timestamp: start + 1,
                contexts: { trace: { trace_id: traceId, span_id: "root" } },
              },
            ]
              .map((line) => JSON.stringify(line))
              .join("\n"),
          }),
      ),
    );
    expect(responses.map(({ status }) => status)).toEqual([200, 200]);
    const json = JSON.parse(
      await runList(traceRoute, { json: true, limit: 1 }, "traceN"),
    ) as { traces: { traceId: string }[] };
    expect(json.traces.map(({ traceId }) => traceId)).toEqual([
      "2222222200000000000000000000bbbb",
    ]);
  });
});
