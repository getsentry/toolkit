import { UserInputError } from "@sentry/api/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  CONTROL_PLANE_PREFIX,
  createLocalControlPlane,
} from "../../../src/commands/local/control-plane.js";
import { createLocalTelemetryReader } from "../../../src/commands/local/mcp-reader.js";
import { CliError } from "../../../src/lib/errors.js";

const CONTROL_TOKEN = "control-token";
const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
/** What `getRunningLocalDaemon` does: a daemon, none, or a throw. */
let discover: () => Promise<unknown> = () =>
  Promise.resolve({ token: CONTROL_TOKEN });

// Read from an in-memory control plane instead of a daemon.
vi.mock("../../../src/commands/local/daemon.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getRunningLocalDaemon: () => discover(),
  requestLocalDaemon: (_state: unknown, path: string, init: RequestInit = {}) =>
    plane.app.request(`${CONTROL_PLANE_PREFIX}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${CONTROL_TOKEN}` },
    }),
}));

afterEach(() => {
  discover = () => Promise.resolve({ token: CONTROL_TOKEN });
});

/** Send an error event envelope into a session. */
async function ingestError(sessionId: string, eventId: string): Promise<void> {
  const response = await plane.app.request(`/stream/${sessionId}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-sentry-envelope" },
    body: [
      { event_id: eventId },
      { type: "event" },
      {
        event_id: eventId,
        level: "error",
        exception: { values: [{ type: "TypeError", value: "boom" }] },
      },
    ]
      .map((line) => JSON.stringify(line))
      .join("\n"),
  });
  expect(response.status).toBe(200);
}

describe("createLocalTelemetryReader", () => {
  const reader = createLocalTelemetryReader();

  test("lists sessions and their events, and opens one by prefix", async () => {
    const session = plane.sessionStore.create({
      label: "mcp-reader",
      cwd: "/app",
    });
    const eventId = "c0ffee00c0ffee00c0ffee00c0ffee00";
    await ingestError(session.id, eventId);

    const sessions = await reader.listSessions();
    expect(sessions.find(({ id }) => id === session.id)).toMatchObject({
      label: "mcp-reader",
      cwd: "/app",
      state: "open",
    });

    const events = await reader.listEvents("mcp-reader");
    expect(events).toEqual([
      expect.objectContaining({
        eventId,
        type: "error",
        title: "TypeError: boom",
        itemTypes: ["event"],
      }),
    ]);

    const lookup = await reader.getEvent(session.id, "c0ffee00");
    expect(lookup.status).toBe("found");
    if (lookup.status !== "found") return;
    expect(lookup.event.eventId).toBe(eventId);
    expect(lookup.event.items).toEqual([
      {
        type: "event",
        payload: expect.objectContaining({ event_id: eventId, level: "error" }),
      },
    ]);
    expect(lookup.event).not.toHaveProperty("envelope");
  });

  test("tells a missing event from a missing session", async () => {
    const session = plane.sessionStore.create({ label: "empty", cwd: "/app" });

    expect(await reader.listEvents("no-such-session")).toBeUndefined();
    expect(await reader.getEvent(session.id, "deadbeef")).toEqual({
      status: "not_found",
    });
    expect(await reader.getEvent("no-such-session", "deadbeef")).toEqual({
      status: "session_not_found",
    });
  });

  test("reports the matches of an ambiguous event ID prefix", async () => {
    const session = plane.sessionStore.create({ label: "twins", cwd: "/app" });
    await ingestError(session.id, "abcdef01aaaaaaaaaaaaaaaaaaaaaaaa");
    await ingestError(session.id, "abcdef01bbbbbbbbbbbbbbbbbbbbbbbb");

    const lookup = await reader.getEvent(session.id, "abcdef01");
    expect(lookup.status).toBe("ambiguous");
    if (lookup.status !== "ambiguous") return;
    expect([...lookup.eventIds].sort()).toEqual([
      "abcdef01aaaaaaaaaaaaaaaaaaaaaaaa",
      "abcdef01bbbbbbbbbbbbbbbbbbbbbbbb",
    ]);
  });

  test("reads nothing when no daemon runs", async () => {
    discover = () => Promise.resolve(undefined);

    expect(await reader.listSessions()).toEqual([]);
    expect(await reader.listEvents("mcp-reader")).toBeUndefined();
  });

  test("turns an unresponsive daemon into input the agent can retry", async () => {
    discover = () =>
      Promise.reject(new CliError("The Local daemon did not respond."));

    await expect(reader.listSessions()).rejects.toBeInstanceOf(UserInputError);
  });

  test("names the capture command", () => {
    expect(reader.captureCommand).toMatch(/ local run$/);
  });
});
