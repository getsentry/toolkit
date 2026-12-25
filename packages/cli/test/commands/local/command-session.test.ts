/** Which session `local run` and `local serve` capture into. */

import { Hono } from "hono";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { joinCommandSession } from "../../../src/commands/local/command-session.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn
import * as daemon from "../../../src/commands/local/daemon.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn
import * as server from "../../../src/commands/local/server.js";
import { originalFetch } from "../../helpers.js";

const realCreate = daemon.createLocalDaemonSession;
const create = vi.spyOn(daemon, "createLocalDaemonSession");
const release = vi.spyOn(daemon, "releaseLocalDaemonSession");
const probe = vi.spyOn(server, "probeLocalHealth");
let sessionPort = 8969;
const savedFetch = globalThis.fetch;
const flags = { host: "localhost" };

async function freePort(): Promise<number> {
  const listener = await server.tryListen(new Hono(), 0, "localhost");
  await server.shutdownServer(listener.server);
  return listener.port;
}

beforeEach(() => {
  sessionPort = 8969;
  globalThis.fetch = originalFetch();
  release.mockClear();
  release.mockResolvedValue();
  probe.mockReset();
  probe.mockResolvedValue("none");
  create.mockReset();
  create.mockImplementation(async ({ cwd, label }) => ({
    id: "id",
    cwd,
    label,
    ingestUrl: `http://127.0.0.1:${sessionPort}/stream/id`,
    streamUrl: `http://127.0.0.1:${sessionPort}/stream/id`,
  }));
});
afterEach(() => {
  globalThis.fetch = savedFetch;
  probe.mockReset();
  create.mockReset();
});

test("joins the session named after the directory, or the named one", async () => {
  const unnamed = await joinCommandSession(flags, "/work/shop");
  expect(unnamed.label).toBe("shop");
  const named = await joinCommandSession(
    { ...flags, session: "web", port: 9000 },
    "/work/shop",
  );
  expect(named.label).toBe("web");
  expect(create.mock.calls.map(([options]) => options.reuse)).toEqual([
    true,
    true,
  ]);
});

test.each([
  // The session is on another port, as the receiver holds this one.
  ["receiver", {}, "http://localhost:8969", undefined],
  ["receiver", { port: 8969 }, "http://localhost:8969", undefined],
  ["receiver", { port: 8969, session: "web" }, undefined, 8969],
  ["foreign", { port: 8969 }, undefined, 8969],
  ["daemon", {}, undefined, undefined],
] as const)(
  "has a session next to a %s with %j",
  async (holder, extra, otherServer, daemonPort) => {
    probe.mockResolvedValue(holder);
    if (holder === "receiver") sessionPort = 9001;
    const session = await joinCommandSession({ ...flags, ...extra }, "/work");
    expect(session.id).toBe("id");
    expect(session.otherServer).toBe(otherServer);
    expect(create.mock.calls[0]?.[0].port).toBe(daemonPort);
  },
);

const LISTENS = /^http:\/\/(localhost|0\.0\.0\.0):\d+$/;

/** Let commands create their sessions in a control plane of their own. */
function createForReal() {
  create.mockImplementation(async (options) => {
    if (!(await daemon.getRunningLocalDaemon())) throw new Error("no daemon");
    return await realCreate(options);
  });
}

test("a port of its own is a listener for the daemon's session", async () => {
  const session = await joinCommandSession(
    { ...flags, port: await freePort() },
    "/work",
  );
  expect(session.id).toBe("id");
  expect(session.ownBuffer).toBe(undefined);
  expect(session.listenUrl).toMatch(LISTENS);
  expect(session.ingestUrl).toBe("http://127.0.0.1:8969/stream/id");
  await session.release();
  expect(release).toHaveBeenCalledOnce();
});

test.each([
  [{ host: "0.0.0.0" }, {}],
  [{ "allowed-origin": ["https://myapp.local"] }, {}],
  [{}, { oneOff: true }],
])("holds the session itself with %j and %j", async (extra, options) => {
  createForReal();
  const session = await joinCommandSession(
    { ...flags, port: await freePort(), ...extra },
    "/work/shop",
    options,
  );
  expect(session.label).toBe("shop");
  expect(session.ownBuffer).toBeDefined();
  expect(session.listenUrl).toMatch(LISTENS);
  // A container or a page of a listed origin can't use the session's own URL.
  if (!("oneOff" in options)) {
    expect(session.ingestUrl).toBe(`${session.listenUrl}/stream`);
  }
  await session.release();
  expect(await daemon.getRunningLocalDaemon()).toBe(undefined);
});

test("next to another receiver, a run that opens up listens on a free port", async () => {
  createForReal();
  probe.mockResolvedValue("receiver");
  const options = { ...flags, "allowed-origin": ["https://myapp.local"] };
  const session = await joinCommandSession({ ...options, port: 9000 }, "/work");
  expect(session.otherServer).toBe("http://localhost:9000");
  expect(new URL(session.listenUrl ?? "").port).not.toBe("9000");
  await session.release();
  // `local serve` was asked to serve on that port.
  await expect(
    joinCommandSession({ ...options, port: 9000 }, "/work", { reads: true }),
  ).rejects.toThrow("Port 9000 is already in use");
  expect(await daemon.getRunningLocalDaemon()).toBe(undefined);
});

test("doesn't treat a listener for the same session as another server", async () => {
  const other = await joinCommandSession(
    { ...flags, port: await freePort() },
    "/work",
  );
  probe.mockResolvedValue("receiver");
  const port = Number(new URL(other.listenUrl ?? "").port);
  for (const reads of [false, true]) {
    // oxlint-disable-next-line no-await-in-loop -- one command at a time
    const session = await joinCommandSession({ ...flags, port }, "/work", {
      reads,
    });
    expect(session.otherServer).toBe(undefined);
    expect(session.listenUrl).toBe(undefined);
  }
  await other.release();
});

test("holds the session itself when no daemon can start, unless it must outlive the command", async () => {
  createForReal();
  for (const session of [undefined, "web"]) {
    // oxlint-disable-next-line no-await-in-loop -- one session at a time
    const joined = await joinCommandSession({ ...flags, session }, "/work");
    expect(joined.label).toBe(session ?? "work");
    expect(joined.ownBuffer).toBeDefined();
    // oxlint-disable-next-line no-await-in-loop -- one session at a time
    await joined.release();
  }
  await expect(
    joinCommandSession(flags, "/work", { needsDaemon: true }),
  ).rejects.toThrow("no daemon");
});
