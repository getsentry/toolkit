/** What a command serves for its session at an address of its own. */

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { startSession, type TestSession } from "./session-server.js";

const EVENT = '{}\n{"type":"event"}\n{"event_id":"e1","message":"hi"}';
const ENVELOPE_TYPE = "application/x-sentry-envelope";
const LAN = "http://192.168.1.5:8969";
const ISSUES = "/api/0/organizations/@local/issues/";

let session: TestSession;
beforeEach(async () => {
  session = await startSession();
});
afterEach(async () => {
  await session.close();
});

const post = (headers: Record<string, string> = {}, body = EVENT) => ({
  method: "POST",
  headers: { "Content-Type": ENVELOPE_TYPE, ...headers },
  body,
});

/** The first chunk of a stream, which closes it. */
async function firstChunk(response: Response): Promise<string> {
  const reader = response.body!.getReader();
  const { value } = await reader.read();
  await reader.cancel();
  return new TextDecoder().decode(value);
}

/** Paths that would let a caller find, change or keep open a session. */
const controls = () =>
  [
    ["GET", "/_local/v1/sessions"],
    ["POST", "/_local/v1/sessions"],
    ["POST", "/_local/v1/stop"],
    ["GET", `/stream/${session.id}`],
    ["POST", `/stream/${session.id}/ui/close`],
    ["GET", "/capabilities"],
    ["POST", "/retention"],
    ["DELETE", "/clear"],
  ] as const;

describe("local serve --host 0.0.0.0", () => {
  test("takes events and serves them to other machines", async () => {
    const app = session.listener({ host: "0.0.0.0" });
    for (const path of ["/stream", "/api/0/envelope/"]) {
      // oxlint-disable-next-line no-await-in-loop -- posts in order
      const taken = await app.request(`${LAN}${path}`, post());
      expect(taken.status).toBe(200);
    }
    const stream = await app.request(`${LAN}/stream`);
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    // This session's events, not the list of sessions.
    expect(await firstChunk(stream)).toContain(`event: ${ENVELOPE_TYPE}\n`);
    const issues = await app.request(`${LAN}${ISSUES}`);
    expect(await issues.json()).toMatchObject([{ title: "hi" }]);
    const hosted = { headers: { Origin: "https://local.sentry.dev" } };
    const viewer = await app.request("http://localhost:8969/stream", hosted);
    expect(viewer.headers.get("access-control-allow-origin")).toBe(
      "https://local.sentry.dev",
    );
    await viewer.body?.cancel();
  });

  test("serves no control of the session, and doesn't name it", async () => {
    const app = session.listener({ host: "0.0.0.0" });
    for (const [method, path] of controls()) {
      // oxlint-disable-next-line no-await-in-loop -- a few requests
      const { status } = await app.request(`${LAN}${path}`, { method });
      expect(status, `${method} ${path}`).toBe(404);
    }
    const health = await app.request(`${LAN}/health`);
    expect(JSON.stringify([...health.headers])).not.toContain(session.id);
  });
});

test("local run --host 0.0.0.0 takes events and serves none", async () => {
  const app = session.listener({ host: "0.0.0.0", reads: false });
  expect((await app.request(`${LAN}/stream`, post())).status).toBe(200);
  for (const path of ["/", "/stream", ISSUES]) {
    // oxlint-disable-next-line no-await-in-loop -- a few requests
    expect((await app.request(`${LAN}${path}`)).status, path).toBe(404);
  }
});

describe("on loopback", () => {
  test("takes events under any hostname, and serves only loopback requests", async () => {
    const app = session.listener();
    const docker = "http://host.docker.internal:8969";
    expect((await app.request(`${docker}/stream`, post())).status).toBe(200);
    for (const path of ["/", "/stream", ISSUES]) {
      // oxlint-disable-next-line no-await-in-loop -- a few requests
      expect((await app.request(`${docker}${path}`)).status, path).toBe(403);
    }
    const rebound = await app.request("http://localhost:8969/stream", {
      headers: { Host: "evil.example:8969" },
    });
    expect(rebound.status).toBe(403);
    for (const [method, path] of controls()) {
      // oxlint-disable-next-line no-await-in-loop -- a few requests
      const { status } = await app.request(`http://localhost:8969${path}`, {
        method,
      });
      expect(status, `${method} ${path}`).toBe(404);
    }
  });

  test("looks like a Spotlight sidecar, and names its session to other commands", async () => {
    const app = session.listener();
    const health = await app.request("http://localhost:8969/health");
    // Spotlight matches this exact string.
    expect(health.headers.get("x-powered-by")).toBe("spotlight-by-sentry");
    expect(health.headers.get("x-sentry-local-session")).toBe(session.id);
    const taken = await app.request("http://localhost:8969/stream", post());
    expect(taken.headers.get("x-powered-by")).toBe("spotlight-by-sentry");
  });

  test("drops the spans of an SDK's own deliveries to it", async () => {
    const url = "http://localhost:9000/stream";
    const body = `{}\n{"type":"transaction"}\n${JSON.stringify({
      spans: ["https://example.com/", url].map((description) => ({
        op: "http.client",
        description: `POST ${description}`,
      })),
    })}`;
    await session.listener().request(url, post({}, body));
    const [stored] = session.buffer.read({ all: true });
    const text = stored?.getData().toString() ?? "";
    expect(text).toContain("https://example.com/");
    expect(text).not.toContain(url);
  });

  test("passes a lease on to nobody", async () => {
    const stream = await session
      .listener()
      .request("http://localhost:8969/stream?lease=unknown");
    expect(stream.status).toBe(200);
    await stream.body?.cancel();
  });
});

describe("browser origins", () => {
  const preflight = (origin: string) => ({
    method: "OPTIONS",
    headers: {
      Origin: origin,
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Private-Network": "true",
    },
  });

  test.each([
    "http://localhost:3000",
    "https://myapp.local",
    "http://dev.test:5173",
  ])("lets pages of %s send and read", async (origin) => {
    const app = session.listener({
      allowedOrigins: ["https://myapp.local", "dev.test"],
    });
    const url = "http://localhost:8969/stream";
    const headers = { Origin: origin };
    const responses = await Promise.all([
      app.request(url, preflight(origin)),
      app.request(url, post(headers)),
      app.request(url, { headers }),
    ]);
    expect(responses.map(({ status }) => status)).toEqual([204, 200, 200]);
    for (const response of responses) {
      expect(response.headers.get("access-control-allow-origin")).toBe(origin);
    }
    // Chrome asks it for a listed origin on a tunnel or LAN host.
    expect(
      responses[0].headers.get("access-control-allow-private-network"),
    ).toBe(origin.includes("localhost") ? null : "true");
    await responses[2].body?.cancel();
  });

  test("takes events from pages of any origin at a URL with the session's ID", async () => {
    // As `local run --host 0.0.0.0` gives it to its apps.
    const app = session.listener({ host: "0.0.0.0", reads: false });
    const origin = "https://myapp.local";
    for (const suffix of ["", "/process/web/api/0/envelope/"]) {
      const url = `${LAN}/stream/${session.id}${suffix}`;
      const event = `{}\n{"type":"event"}\n{"message":"to '${suffix}'"}`;
      for (const init of [preflight(origin), post({ Origin: origin }, event)]) {
        // oxlint-disable-next-line no-await-in-loop -- posts in order
        const response = await app.request(url, init);
        expect(response.ok, `${init.method} ${url}`).toBe(true);
        expect(response.headers.get("access-control-allow-origin")).toBe(
          origin,
        );
      }
    }
    expect(session.buffer.read({ all: true })).toHaveLength(2);
  });

  test("names the session only to requests for this machine", async () => {
    // A website can point a hostname of its own here, and then read this.
    const health = await session
      .listener()
      .request("http://evil.example:8969/health");
    expect(health.status).toBe(200);
    expect(health.headers.get("x-sentry-local-session")).toBe(null);
  });

  test("refuses pages of other origins", async () => {
    const app = session.listener({ allowedOrigins: ["https://myapp.local"] });
    const url = "http://localhost:8969/stream";
    for (const origin of ["http://myapp.local", "https://evil.example"]) {
      const headers = { Origin: origin };
      for (const init of [preflight(origin), post(headers), { headers }]) {
        // oxlint-disable-next-line no-await-in-loop -- a few requests
        expect((await app.request(url, init)).status, origin).toBe(403);
      }
    }
    expect(session.buffer.read({ all: true })).toEqual([]);
  });
});
