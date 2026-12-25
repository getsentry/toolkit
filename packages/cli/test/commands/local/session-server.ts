/** Sessions of a control plane in the test process, instead of the daemon's. */

import { Hono } from "hono";
import { afterEach, beforeEach } from "vitest";
import { createLocalControlPlane } from "../../../src/commands/local/control-plane.js";
import { isLoopbackHost } from "../../../src/commands/local/loopback.js";
import type { ReceiverBuffer } from "../../../src/commands/local/receiver-ingest.js";
import {
  shutdownServer,
  tryListen,
} from "../../../src/commands/local/server.js";
import { createSessionListener } from "../../../src/commands/local/session-listener.js";
import { extractFetchUrl, originalFetch } from "../../helpers.js";

/** An open session, and the app that a command would listen with for it. */
export type TestSession = {
  id: string;
  streamUrl: string;
  buffer: ReceiverBuffer;
  /** The app of `local serve` on the default host, with `options`. */
  listener: (
    options?: Partial<Parameters<typeof createSessionListener>[1]>,
  ) => Hono;
  close: () => Promise<void>;
};

export async function startSession(): Promise<TestSession> {
  const app = new Hono();
  const { server, port } = await tryListen(app, 0, "127.0.0.1", { retries: 0 });
  const plane = createLocalControlPlane({
    controlToken: "test-control-token",
    host: "127.0.0.1",
    port,
  });
  app.all("*", (c) => plane.app.fetch(c.req.raw, c.env));
  const { id } = plane.sessionStore.create({ label: "test", cwd: "/work" });
  const streamUrl = `http://127.0.0.1:${port}/stream/${id}`;
  return {
    id,
    streamUrl,
    buffer: plane.sessionStore.getBuffer(id),
    listener: (options) =>
      createSessionListener(
        { id, streamUrl },
        { host: "localhost", reads: true, ...options },
      ),
    close: () => shutdownServer(server),
  };
}

/** The `local serve` of another command, on a free loopback port. */
export async function startServe(): Promise<{
  port: number;
  buffer: ReceiverBuffer;
  close: () => Promise<void>;
}> {
  const session = await startSession();
  const { server, port } = await tryListen(session.listener(), 0, "127.0.0.1");
  return {
    port,
    buffer: session.buffer,
    close: async () => {
      await shutdownServer(server);
      await session.close();
    },
  };
}

type Daemon = typeof import("../../../src/commands/local/daemon.js");

/**
 * The daemon module, for `vi.mock`, when no daemon can start: each command
 * then holds its session itself.
 */
export function withoutDaemon(actual: Daemon): Daemon {
  return {
    ...actual,
    createLocalDaemonSession: async (options) => {
      if (!(await actual.getRunningLocalDaemon())) {
        throw new Error("no daemon in this test");
      }
      return await actual.createLocalDaemonSession(options);
    },
  };
}

/** Let commands reach the sessions they hold, which the preload's `fetch` doesn't. */
export function allowLoopbackFetch(): void {
  let saved: typeof fetch;
  beforeEach(() => {
    saved = globalThis.fetch;
    const fallback = saved;
    globalThis.fetch = async (...[input, init]: Parameters<typeof fetch>) => {
      const { hostname, pathname } = new URL(extractFetchUrl(input));
      return isLoopbackHost(hostname) && pathname !== "/health"
        ? await originalFetch()(input, init)
        : await fallback(input, init);
    };
  });
  afterEach(() => {
    globalThis.fetch = saved;
  });
}
