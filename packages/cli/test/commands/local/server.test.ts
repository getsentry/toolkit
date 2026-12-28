/**
 * Tests for the `sentry local serve` command infrastructure.
 *
 * Exercises the tail, the port probe, feedSSELine, and parsePort.
 */

import { createLocalControlPlane } from "../../../src/commands/local/control-plane.js";
import { logger } from "../../../src/lib/logger.js";
import { Hono } from "hono";
import {
  createServer as createNetServer,
  type Server as NetServer,
  type Socket,
} from "node:net";
import { createServer as createTlsServer } from "node:tls";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  type MockInstance,
  test,
  vi,
} from "vitest";
import {
  consumeSSE,
  feedSSELine,
  MAX_BODY_BYTES,
  parsePort,
  probeLocalHealth,
  SERVER_IDENTIFIER,
  serverCommand,
  tryListen,
} from "../../../src/commands/local/server.js";
import { openBrowser } from "../../../src/lib/browser.js";
import { PORT_IN_USE_FIELD, ValidationError } from "../../../src/lib/errors.js";
import { SENTRY_CONTENT_TYPE } from "../../../src/lib/formatters/local.js";
import { at, originalFetch, refuseLocalHealthProbes } from "../../helpers.js";
import {
  allowLoopbackFetch,
  startServe,
  startSession,
} from "./session-server.js";

vi.mock("../../../src/commands/local/daemon.js", async (importOriginal) => {
  const { withoutDaemon } = await import("./session-server.js");
  return withoutDaemon(await importOriginal());
});

vi.mock("../../../src/lib/browser.js", () => ({
  openBrowser: vi.fn().mockResolvedValue(true),
}));

type ServeFunc = (
  this: object,
  flags: {
    port: number;
    host: string;
    quiet: boolean;
    filter: ("error" | "transaction" | "log" | "ai")[];
    format: "human" | "json";
    attributes: boolean;
    open: boolean;
    session?: string;
  },
) => Promise<void>;

function interceptShutdownSignal() {
  let handler: (() => void) | undefined;
  const originalOn = process.on.bind(process);
  const originalOnce = process.once.bind(process);
  const onSpy = vi.spyOn(process, "on").mockImplementation(((
    event: string,
    listener: () => void,
  ) => {
    if (event === "SIGINT") {
      handler = listener;
      return process;
    }
    return originalOn(event, listener);
  }) as typeof process.on);
  const onceSpy = vi.spyOn(process, "once").mockImplementation(((
    event: string,
    listener: () => void,
  ) => {
    if (event === "SIGINT") {
      handler = listener;
      return process;
    }
    return originalOnce(event, listener);
  }) as typeof process.once);

  return {
    trigger() {
      if (!handler) {
        throw new Error("Expected a SIGINT handler");
      }
      handler();
    },
    restore() {
      onSpy.mockRestore();
      onceSpy.mockRestore();
    },
  };
}

test("reports the scoped SSE endpoint on initial attach failure", async () => {
  const savedFetch = globalThis.fetch;
  globalThis.fetch = vi
    .fn()
    .mockResolvedValue(new Response(null, { status: 401 }));
  const writes: string[] = [];
  const spy = vi
    .spyOn(process.stderr, "write")
    .mockImplementation((chunk: string | Uint8Array) => {
      writes.push(chunk.toString());
      return true;
    });
  try {
    await consumeSSE({
      streamUrl: "http://127.0.0.1:8969/stream/session-id",
      activeFilters: new Set(),
      signal: new AbortController().signal,
    });
  } finally {
    globalThis.fetch = savedFetch;
    spy.mockRestore();
  }
  expect(writes.join("")).toContain("/stream/session-id");
});

test.each([
  { quiet: false, closedBeforeAttach: true },
  { quiet: true, closedBeforeAttach: true },
  { quiet: false, closedBeforeAttach: false },
  { quiet: true, closedBeforeAttach: false },
])(
  "stops a scoped tail on Close ($quiet quiet, $closedBeforeAttach already closed)",
  async ({ quiet, closedBeforeAttach }) => {
    const plane = createLocalControlPlane({ controlToken: "tail-test" });
    const session = plane.sessionStore.create({
      label: "saved",
      cwd: "/saved",
    });
    const base = `http://localhost:8969/stream/${session.id}`;
    await plane.app.request(base, {
      method: "POST",
      headers: { "Content-Type": SENTRY_CONTENT_TYPE },
      body: '{"event_id":"saved"}\n{"type":"event"}\n{"message":"saved event"}',
    });
    if (closedBeforeAttach) plane.sessionStore.close(session.id);
    const savedFetch = globalThis.fetch;
    let requests = 0;
    globalThis.fetch = async (input, init) => {
      requests += 1;
      const url = input instanceof Request ? input.url : input.toString();
      const response = await plane.app.request(url, init);
      if (!closedBeforeAttach)
        queueMicrotask(() => plane.sessionStore.close(session.id));
      return response;
    };
    const output: string[] = [];
    const info = vi.spyOn(logger, "info").mockImplementation(() => {});
    try {
      await consumeSSE({
        streamUrl: base,
        activeFilters: new Set(),
        signal: AbortSignal.timeout(1200),
        useJson: true,
        onRecord: (record) => output.push(JSON.stringify(record)),
        quiet,
      });
      expect(requests).toBe(1);
      expect(info.mock.calls.flat().join(" ")).not.toContain("reconnecting");
      if (quiet) expect(output).toHaveLength(0);
      else {
        expect(output).toHaveLength(1);
        expect(output.join("")).toContain("saved event");
      }
    } finally {
      globalThis.fetch = savedFetch;
      info.mockRestore();
    }
  },
);

test.each([
  {
    gone: "refuses connections",
    reconnect: () =>
      Promise.reject(
        new TypeError("fetch failed", {
          cause: Object.assign(new Error("connect ECONNREFUSED"), {
            code: "ECONNREFUSED",
          }),
        }),
      ),
  },
  {
    gone: "no longer knows the session",
    reconnect: () => Promise.resolve(new Response(null, { status: 404 })),
  },
])(
  "stops a scoped tail with one warning when the daemon $gone",
  async ({ reconnect }) => {
    const savedFetch = globalThis.fetch;
    let requests = 0;
    globalThis.fetch = () => {
      requests += 1;
      // The first stream opens, then ends when the daemon stops.
      return requests === 1
        ? Promise.resolve(
            new Response("", {
              headers: { "Content-Type": "text/event-stream" },
            }),
          )
        : reconnect();
    };
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const info = vi.spyOn(logger, "info").mockImplementation(() => {});
    const signal = AbortSignal.timeout(6000);
    try {
      await consumeSSE({
        streamUrl: "http://127.0.0.1:8969/stream/session-id",
        activeFilters: new Set(),
        signal,
      });
      expect(signal.aborted).toBe(false);
      expect(requests).toBe(2);
      expect(warn.mock.calls.map((call) => String(call[0]))).toEqual([
        expect.stringContaining(
          "The Local daemon stopped or restarted, so this session is no longer capturing",
        ),
      ]);
    } finally {
      globalThis.fetch = savedFetch;
      warn.mockRestore();
      info.mockRestore();
    }
  },
);

test("keeps reading after a retained reset notification until Close", async () => {
  const savedFetch = globalThis.fetch;
  const envelope = [{}, [[{ type: "event" }, { message: "after reset" }]]];
  globalThis.fetch = async () =>
    new Response(
      [
        'event: sentry.local.session\ndata: {"state":"retained","action":"reset"}\n\n',
        `event: application/x-sentry-envelope\ndata: ${JSON.stringify(envelope)}\n\n`,
        'event: sentry.local.session\ndata: {"state":"retained"}\n\n',
      ].join(""),
      { headers: { "Content-Type": "text/event-stream" } },
    );
  const output: string[] = [];
  const signal = AbortSignal.timeout(1000);
  try {
    await consumeSSE({
      streamUrl: "http://localhost:8969/stream/session-id",
      activeFilters: new Set(),
      signal,
      useJson: true,
      onRecord: (record) => output.push(JSON.stringify(record)),
    });
    expect(signal.aborted).toBe(false);
    expect(output).toHaveLength(1);
    expect(output.join("")).toContain("after reset");
  } finally {
    globalThis.fetch = savedFetch;
  }
});

refuseLocalHealthProbes();
allowLoopbackFetch();

describe("parsePort", () => {
  test("parses valid port numbers", () => {
    expect(parsePort("8969")).toBe(8969);
    expect(parsePort("0")).toBe(0);
    expect(parsePort("65535")).toBe(65_535);
  });

  test("throws on negative port", () => {
    expect(() => parsePort("-1")).toThrow(ValidationError);
  });

  test("throws on port above 65535", () => {
    expect(() => parsePort("70000")).toThrow(ValidationError);
  });

  test("throws on non-integer", () => {
    expect(() => parsePort("8969.5")).toThrow(ValidationError);
  });

  test("throws on non-numeric", () => {
    expect(() => parsePort("abc")).toThrow();
  });
});

describe("sentry local serve --open", () => {
  let info: MockInstance<(typeof logger)["info"]>;
  beforeEach(() => {
    info = vi.spyOn(logger, "info").mockImplementation(() => {});
  });
  afterEach(() => {
    info.mockRestore();
  });
  function expectViewerHint() {
    const hints = info.mock.calls
      .map((c) => String(c[0]))
      .filter((line) => line.startsWith("View events at "));
    expect(hints).toHaveLength(1);
    const url = new URL(hints[0]!.slice("View events at ".length));
    expect(url.origin).toBe("https://local.sentry.dev");
    expect(new URL(url.searchParams.get("url")!).pathname).toBe("/stream");
  }
  const flags = {
    host: "127.0.0.1",
    quiet: true,
    filter: [],
    format: "human" as const,
    attributes: false,
    open: true,
  };

  test("scoped serve opens the same url link that it prints", async () => {
    const daemon = await import("../../../src/commands/local/daemon.js");
    const { id, streamUrl, close } = await startSession();
    const create = vi
      .spyOn(daemon, "createLocalDaemonSession")
      .mockResolvedValue({
        id,
        cwd: "/web",
        label: "web",
        streamUrl,
        ingestUrl: streamUrl,
      });
    const retain = vi
      .spyOn(daemon, "retainLocalDaemonSession")
      .mockResolvedValue(undefined);
    const signal = interceptShutdownSignal();
    const opener = vi.mocked(openBrowser);
    opener.mockClear();
    const func = (await serverCommand.loader()) as unknown as ServeFunc;
    try {
      const command = func.call(
        { cwd: "/web" },
        { ...flags, port: 0, session: "web" },
      );
      await vi.waitFor(() => expect(opener).toHaveBeenCalledTimes(1));
      signal.trigger();
      await command;
      expectViewerHint();
      const url = new URL(at(opener.mock.calls, 0)[0]);
      expect(url.hash).toBe("");
      expect(url.searchParams.get("session")).toBe(id);
    } finally {
      signal.restore();
      create.mockRestore();
      retain.mockRestore();
      await close();
    }
  });

  test("scoped serve joins the open session and gives back its lease instead of closing it", async () => {
    const daemon = await import("../../../src/commands/local/daemon.js");
    const { id, streamUrl, close } = await startSession();
    const create = vi
      .spyOn(daemon, "createLocalDaemonSession")
      .mockResolvedValue({
        id,
        cwd: "/web",
        label: "web",
        streamUrl,
        ingestUrl: streamUrl,
        reused: true,
        leaseId: "lease-1",
      });
    const release = vi
      .spyOn(daemon, "releaseLocalDaemonSession")
      .mockResolvedValue(undefined);
    const retain = vi.spyOn(daemon, "retainLocalDaemonSession");
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const signal = interceptShutdownSignal();
    const func = (await serverCommand.loader()) as unknown as ServeFunc;
    try {
      const command = func.call(
        { cwd: "/web" },
        { ...flags, open: false, port: 0, session: "web", "max-envelopes": 50 },
      );
      await vi.waitFor(() => expect(create).toHaveBeenCalled());
      signal.trigger();
      await command;
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({ label: "web", reuse: true }),
      );
      // The joined session keeps its own limit, and serve says so.
      expect(warn.mock.calls.map((c) => String(c[0]))).toContainEqual(
        expect.stringContaining("--max-envelopes doesn't change"),
      );
      // A run that joined the session keeps it open after serve exits.
      expect(release).toHaveBeenCalledWith(
        expect.objectContaining({ id, leaseId: "lease-1" }),
        undefined,
      );
      expect(retain).not.toHaveBeenCalled();
    } finally {
      signal.restore();
      create.mockRestore();
      release.mockRestore();
      retain.mockRestore();
      warn.mockRestore();
      await close();
    }
  });

  test("scoped serve prints a viewer link to its session", async () => {
    const daemon = await import("../../../src/commands/local/daemon.js");
    const { id, streamUrl, close } = await startSession();
    const create = vi
      .spyOn(daemon, "createLocalDaemonSession")
      .mockResolvedValue({
        id,
        cwd: "/web",
        label: "web",
        streamUrl,
        ingestUrl: streamUrl,
      });
    const retain = vi
      .spyOn(daemon, "retainLocalDaemonSession")
      .mockResolvedValue(undefined);
    const signal = interceptShutdownSignal();
    const func = (await serverCommand.loader()) as unknown as ServeFunc;
    try {
      const command = func.call(
        { cwd: "/web" },
        { ...flags, open: false, port: 0, session: "web" },
      );
      const hints = () =>
        info.mock.calls
          .map((c) => String(c[0]))
          .filter((line) => line.startsWith("View events at "));
      await vi.waitFor(() => expect(hints()).toHaveLength(1));
      signal.trigger();
      await command;
      const url = new URL(hints()[0]!.slice("View events at ".length));
      expect(url.searchParams.get("url")).toBe(
        new URL("/stream", streamUrl).href,
      );
      expect(url.searchParams.get("session")).toBe(id);
    } finally {
      signal.restore();
      create.mockRestore();
      retain.mockRestore();
      await close();
    }
  });

  test("opens the UI for a session of its own", async () => {
    const signal = interceptShutdownSignal();
    const openBrowserMock = vi.mocked(openBrowser);
    openBrowserMock.mockClear();
    const func = (await serverCommand.loader()) as unknown as ServeFunc;

    try {
      const command = func.call({ cwd: "/web" }, { ...flags, port: 0 });
      await vi.waitFor(() => expect(openBrowserMock).toHaveBeenCalledTimes(1));
      signal.trigger();
      await command;
      expectViewerHint();
      expect(info.mock.calls.map((c) => String(c[0]))).toContainEqual(
        expect.stringContaining("OTLP:"),
      );
    } finally {
      signal.restore();
    }

    expect(openBrowserMock).toHaveBeenCalledWith(
      expect.stringMatching(
        /^http:\/\/localhost:5173\/\?url=http%3A%2F%2Flocalhost%3A\d+%2Fstream&session=[\w-]+$/,
      ),
    );
  });
});

describe("feedSSELine", () => {
  function makeState() {
    return { eventType: "", dataLines: [], id: "" };
  }

  test("parses event type", () => {
    const state = makeState();
    const events: Array<{ type: string; data: string; id: string }> = [];
    feedSSELine(
      "event: application/x-sentry-envelope",
      state,
      (type, data, id) => events.push({ type, data, id }),
    );
    expect(state.eventType).toBe("application/x-sentry-envelope");
    expect(events).toHaveLength(0);
  });

  test("parses data lines", () => {
    const state = makeState();
    const events: Array<{ type: string; data: string; id: string }> = [];
    feedSSELine("data: hello", state, (type, data, id) =>
      events.push({ type, data, id }),
    );
    expect(state.dataLines).toEqual(["hello"]);
    expect(events).toHaveLength(0);
  });

  test("parses id field", () => {
    const state = makeState();
    const events: Array<{ type: string; data: string; id: string }> = [];
    feedSSELine("id: abc-123", state, (type, data, id) =>
      events.push({ type, data, id }),
    );
    expect(state.id).toBe("abc-123");
  });

  test("dispatches event on empty line", () => {
    const state = makeState();
    const events: Array<{ type: string; data: string; id: string }> = [];
    const cb = (type: string, data: string, id: string) =>
      events.push({ type, data, id });

    feedSSELine("event: test-event", state, cb);
    feedSSELine("id: evt-1", state, cb);
    feedSSELine("data: payload", state, cb);
    feedSSELine("", state, cb);

    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({
      type: "test-event",
      data: "payload",
      id: "evt-1",
    });
  });

  test("resets state after dispatch", () => {
    const state = makeState();
    const events: Array<{ type: string; data: string; id: string }> = [];
    const cb = (type: string, data: string, id: string) =>
      events.push({ type, data, id });

    feedSSELine("event: first", state, cb);
    feedSSELine("data: one", state, cb);
    feedSSELine("", state, cb);

    expect(state.eventType).toBe("");
    expect(state.dataLines).toEqual([]);
    expect(state.id).toBe("");
  });

  test("concatenates multiple data lines with newline", () => {
    const state = makeState();
    const events: Array<{ type: string; data: string; id: string }> = [];
    const cb = (type: string, data: string, id: string) =>
      events.push({ type, data, id });

    feedSSELine("data: line1", state, cb);
    feedSSELine("data: line2", state, cb);
    feedSSELine("", state, cb);

    expect(events[0]?.data).toBe("line1\nline2");
  });

  test("does not dispatch on empty line with no data", () => {
    const state = makeState();
    const events: Array<{ type: string; data: string; id: string }> = [];
    feedSSELine("", state, (type, data, id) => events.push({ type, data, id }));
    expect(events).toHaveLength(0);
  });

  test("handles data without leading space", () => {
    const state = makeState();
    const events: Array<{ type: string; data: string; id: string }> = [];
    const cb = (type: string, data: string, id: string) =>
      events.push({ type, data, id });

    feedSSELine("data:nospace", state, cb);
    feedSSELine("", state, cb);

    expect(events[0]?.data).toBe("nospace");
  });
});

describe("sentry local serve --session", () => {
  test("rejects a non-loopback --host before starting the daemon (CLI-5CY)", async () => {
    const daemon = await import("../../../src/commands/local/daemon.js");
    const create = vi.spyOn(daemon, "createLocalDaemonSession");
    const func = (await serverCommand.loader()) as unknown as ServeFunc;
    try {
      const error = await func
        .call(
          { cwd: "/web" },
          {
            port: 8969,
            host: "0.0.0.0",
            quiet: true,
            filter: [],
            format: "human",
            attributes: false,
            open: false,
            session: "web",
          },
        )
        .catch((err: unknown) => err);
      expect(error).toBeInstanceOf(ValidationError);
      expect(error).toMatchObject({
        field: "host.not_loopback",
        message: expect.stringContaining(
          "--session requires a loopback --host",
        ),
      });
      expect(create).not.toHaveBeenCalled();
    } finally {
      create.mockRestore();
    }
  });
});

describe("sentry local serve on a port held by another process", () => {
  test("fails instead of attaching", async () => {
    const foreign = new Hono();
    foreign.get("/health", (c) => c.text("Not Found", 404));
    const { server, port } = await tryListen(foreign, 0, "127.0.0.1");
    const savedFetch = globalThis.fetch;
    const realFetch = (globalThis as { __originalFetch?: typeof fetch })
      .__originalFetch;
    if (realFetch) {
      globalThis.fetch = realFetch;
    }
    const func = (await serverCommand.loader()) as unknown as ServeFunc;

    try {
      const error = await func
        .call(
          { cwd: "/web" },
          {
            port,
            host: "127.0.0.1",
            quiet: true,
            filter: [],
            format: "human",
            attributes: false,
            open: false,
          },
        )
        .catch((err: unknown) => err);
      expect(error).toBeInstanceOf(ValidationError);
      expect(error).toMatchObject({
        field: PORT_IN_USE_FIELD,
        message: expect.stringContaining(
          `Port ${port} is already in use by another process`,
        ),
      });
    } finally {
      globalThis.fetch = savedFetch;
      await new Promise<void>((done) => server.close(() => done()));
    }
  });
});

describe("probeLocalHealth", () => {
  test("finds a receiver whose /health answers with an error status", async () => {
    // Spotlight's sidecar can 5xx on /health while still holding the port and
    // ingesting envelopes. Reporting "no server" made the CLI try to bind the
    // port anyway and abort with "Port 8969 is already in use".
    // The sidecar sets X-Powered-By in middleware, so the header comes back
    // with the error too.
    const unhealthy = new Hono();
    unhealthy.get("/health", (c) => {
      c.header("X-Powered-By", SERVER_IDENTIFIER);
      return c.text("Internal Server Error", 500);
    });
    const { server, port } = await tryListen(unhealthy, 0, "127.0.0.1");

    const savedFetch = globalThis.fetch;
    const realFetch = (globalThis as { __originalFetch?: typeof fetch })
      .__originalFetch;
    if (realFetch) {
      globalThis.fetch = realFetch;
    }

    try {
      await expect(
        probeLocalHealth(`http://127.0.0.1:${port}`, 2000),
      ).resolves.toBe("receiver");
    } finally {
      globalThis.fetch = savedFetch;
      await new Promise<void>((done) => server.close(() => done()));
    }
  });

  /** Who the probe says holds `port`, over a real connection. */
  async function holderOf(port: number): Promise<string> {
    const savedFetch = globalThis.fetch;
    globalThis.fetch = originalFetch();
    try {
      return await probeLocalHealth(`http://127.0.0.1:${port}`, 500);
    } finally {
      globalThis.fetch = savedFetch;
    }
  }

  /** Listen on a free loopback port with a raw TCP or TLS server. */
  async function listenRaw(
    server: NetServer,
  ): Promise<{ server: NetServer; port: number }> {
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Expected a TCP address");
    }
    return { server, port: address.port };
  }

  function closeRaw(server: NetServer, sockets: Set<Socket>): Promise<void> {
    for (const socket of sockets) socket.destroy();
    return new Promise<void>((done) => server.close(() => done()));
  }

  test("finds a listener that never answers /health", async () => {
    const sockets = new Set<Socket>();
    const { server, port } = await listenRaw(
      createNetServer((socket) => sockets.add(socket)),
    );
    try {
      expect(await holderOf(port)).toBe("unresponsive");
    } finally {
      await closeRaw(server, sockets);
    }
  }, 10_000);

  test("finds a listener that does not speak HTTP", async () => {
    const sockets = new Set<Socket>();
    const { server, port } = await listenRaw(
      createNetServer((socket) => {
        sockets.add(socket);
        socket.write("SSH-2.0-OpenSSH_9.6\r\n");
      }),
    );
    try {
      expect(await holderOf(port)).toBe("unresponsive");
    } finally {
      await closeRaw(server, sockets);
    }
  });

  test("finds a listener that speaks TLS", async () => {
    const sockets = new Set<Socket>();
    const tls = createTlsServer({});
    tls.on("connection", (socket: Socket) => sockets.add(socket));
    tls.on("tlsClientError", () => {});
    const { server, port } = await listenRaw(tls);
    try {
      expect(await holderOf(port)).toBe("unresponsive");
    } finally {
      await closeRaw(server, sockets);
    }
  });

  test("does not follow a /health that redirects to a receiver", async () => {
    const receiver = await startServe();
    const redirect = new Hono();
    redirect.get("/health", (c) =>
      c.redirect(`http://127.0.0.1:${receiver.port}/health`, 302),
    );
    const { server, port } = await tryListen(redirect, 0, "127.0.0.1");
    try {
      expect(await holderOf(port)).toBe("foreign");
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
      await receiver.close();
    }
  });

  test("finds a Sentry Local daemon", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("OK", { headers: { "X-Sentry-Local-Mode": "daemon" } }),
      ),
    );
    try {
      await expect(
        probeLocalHealth("http://127.0.0.1:8969", 2000),
      ).resolves.toBe("daemon");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("finds nothing when no server is running", async () => {
    vi.stubGlobal("fetch", rejectLikeNodeFetch("ECONNREFUSED"));
    try {
      await expect(
        probeLocalHealth("http://127.0.0.1:19999", 2000),
      ).resolves.toBe("none");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("finds nothing when both localhost addresses refuse", async () => {
    // Dual-stack `localhost`: Node wraps both refusals in an AggregateError
    // and copies ECONNREFUSED onto it.
    const refused = Object.assign(
      new AggregateError(
        [
          Object.assign(new Error("connect ECONNREFUSED ::1:8969"), {
            code: "ECONNREFUSED",
          }),
          Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:8969"), {
            code: "ECONNREFUSED",
          }),
        ],
        // oxlint-disable-next-line unicorn/error-message -- Node gives this AggregateError an empty message
        "",
      ),
      { code: "ECONNREFUSED" },
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed", { cause: refused });
      }),
    );
    try {
      await expect(
        probeLocalHealth("http://localhost:8969", 2000),
      ).resolves.toBe("none");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test.each([
    "ENOTFOUND",
    "EAI_AGAIN",
    "EHOSTUNREACH",
    "ENETUNREACH",
    "EADDRNOTAVAIL",
  ])(
    "finds nothing at an address it cannot reach (%s), so the bind reports it",
    async (code) => {
      // A bad --host is not a busy port; the bind's own error says what's wrong.
      vi.stubGlobal("fetch", rejectLikeNodeFetch(code));
      try {
        await expect(
          probeLocalHealth("http://typo.invalid:8969", 2000),
        ).resolves.toBe("none");
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  test("finds nothing at an OS-assigned port without probing it", async () => {
    // --port 0 asks the OS for a free port, so there is nothing to attach to.
    // On macOS, fetching port 0 fails with EADDRNOTAVAIL, not a refusal.
    const fetchSpy = vi.fn(async () => new Response("OK"));
    vi.stubGlobal("fetch", fetchSpy);
    try {
      await expect(probeLocalHealth("http://127.0.0.1:0", 2000)).resolves.toBe(
        "none",
      );
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("finds nothing at a free port that fetch refuses to dial", async () => {
    // Node's fetch blocks some ports (6000, 10080, ...) with "bad port" before
    // it connects, so the failure says nothing about the port.
    const probe = createNetServer();
    await new Promise<void>((done) => probe.listen(0, "127.0.0.1", done));
    const port = (probe.address() as { port: number }).port;
    await new Promise<void>((done) => probe.close(() => done()));
    vi.stubGlobal("fetch", rejectLikeBlockedPort());
    try {
      await expect(
        probeLocalHealth(`http://127.0.0.1:${port}`, 2000),
      ).resolves.toBe("none");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("finds a listener on a port that fetch refuses to dial", async () => {
    const holder = createNetServer((socket) => socket.resume());
    await new Promise<void>((done) => holder.listen(0, "127.0.0.1", done));
    const port = (holder.address() as { port: number }).port;
    vi.stubGlobal("fetch", rejectLikeBlockedPort());
    try {
      await expect(
        probeLocalHealth(`http://127.0.0.1:${port}`, 2000),
      ).resolves.toBe("unresponsive");
    } finally {
      vi.unstubAllGlobals();
      await new Promise<void>((done) => holder.close(() => done()));
    }
  });
});

/** A fetch that fails the way Node's does for a port it blocks, like 6000. */
function rejectLikeBlockedPort() {
  return vi.fn(async () => {
    throw new TypeError("fetch failed", { cause: new Error("bad port") });
  });
}

/** A fetch that fails the way Node's does when the connection fails with `code`. */
function rejectLikeNodeFetch(code: string) {
  return vi.fn(async () => {
    throw new TypeError("fetch failed", {
      cause: Object.assign(new Error(`connect ${code}`), { code }),
    });
  });
}

describe("oversized envelopes", () => {
  /** One byte over the encoded ingest limit; SDKs ignore the 413 and drop it. */
  const OVERSIZED_BODY = "x".repeat(MAX_BODY_BYTES + 1);
  const OVERSIZED_WARNING = /over the .*ingest limit/;

  function postOversized(app: Hono, url: string): Promise<Response> {
    return Promise.resolve(
      app.request(url, {
        method: "POST",
        headers: { "Content-Type": SENTRY_CONTENT_TYPE },
        body: OVERSIZED_BODY,
      }),
    );
  }

  test("a session tail warns when the daemon rejects an oversized envelope", async () => {
    const plane = createLocalControlPlane({ controlToken: "oversize-test" });
    const session = plane.sessionStore.create({ label: "web", cwd: "/web" });
    const base = `http://localhost:8969/stream/${session.id}`;
    const savedFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : input.toString();
      const response = await plane.app.request(url, init);
      setTimeout(() => {
        void (async () => {
          await postOversized(plane.app, base);
          await postOversized(plane.app, base);
          plane.sessionStore.close(session.id);
        })();
      }, 50);
      return response;
    };
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      await consumeSSE({
        streamUrl: base,
        activeFilters: new Set(),
        signal: AbortSignal.timeout(3000),
      });
      const warnings = warn.mock.calls
        .map((call) => String(call[0]))
        .filter((line) => OVERSIZED_WARNING.test(line));
      // The second drop is held back, then printed when the tail ends.
      expect(warnings).toEqual([
        expect.stringMatching(/^Dropped an envelope over/),
        expect.stringMatching(/^Dropped 1 more envelope over/),
      ]);
    } finally {
      globalThis.fetch = savedFetch;
      warn.mockRestore();
    }
  });
});
