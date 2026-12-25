/** Which session `local run` and `local serve` capture into. */

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { joinCommandSession } from "../../../src/commands/local/command-session.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn
import * as daemon from "../../../src/commands/local/daemon.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn
import * as server from "../../../src/commands/local/server.js";

const create = vi.spyOn(daemon, "createLocalDaemonSession");
const probe = vi.spyOn(server, "probeLocalHealth");
const flags = { host: "localhost" };

beforeEach(() => {
  probe.mockReset();
  probe.mockResolvedValue("none");
  create.mockReset();
  create.mockImplementation(async ({ cwd, label }) => ({
    id: "id",
    cwd,
    label,
    ingestUrl: "http://127.0.0.1:8969/stream/id",
    streamUrl: "http://127.0.0.1:8969/stream/id",
  }));
});
afterEach(() => {
  probe.mockReset();
  create.mockReset();
});

test("joins the session named after the directory, or the named one", async () => {
  const unnamed = await joinCommandSession(flags, "/work/shop");
  expect(unnamed?.label).toBe("shop");
  const named = await joinCommandSession(
    { ...flags, session: "web", port: 9000 },
    "/work/shop",
  );
  expect(named?.label).toBe("web");
  expect(create.mock.calls.map(([options]) => options.reuse)).toEqual([
    true,
    true,
  ]);
});

test.each([
  { host: "0.0.0.0" },
  { port: 9000 },
  { "allowed-origin": ["https://myapp.local"] },
])("%j needs a receiver of its own", async (extra) => {
  expect(await joinCommandSession({ ...flags, ...extra }, "/work")).toBe(
    undefined,
  );
  expect(create).not.toHaveBeenCalled();
});

test.each([
  ["receiver", {}, "http://localhost:8969", undefined],
  ["receiver", { port: 8969 }, "http://localhost:8969", undefined],
  ["receiver", { port: 8969, session: "web" }, undefined, 8969],
  ["foreign", { port: 8969 }, undefined, 8969],
  ["daemon", {}, undefined, undefined],
] as const)(
  "has a session next to a %s with %j",
  async (holder, extra, otherServer, daemonPort) => {
    probe.mockResolvedValue(holder);
    const session = await joinCommandSession({ ...flags, ...extra }, "/work");
    expect(session?.id).toBe("id");
    expect(session?.otherServer).toBe(otherServer);
    expect(create.mock.calls[0]?.[0].port).toBe(daemonPort);
  },
);

test("does without a session when the daemon can't start, unless one was named", async () => {
  create.mockRejectedValue(new Error("no daemon"));
  expect(await joinCommandSession(flags, "/work")).toBe(undefined);
  await expect(
    joinCommandSession({ ...flags, session: "web" }, "/work"),
  ).rejects.toThrow("no daemon");
});
