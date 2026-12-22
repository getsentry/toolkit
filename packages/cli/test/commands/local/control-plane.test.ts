import { request } from "node:http";
import { gzipSync } from "node:zlib";
import { describe, expect, test, vi } from "vitest";
import { envelopeSender } from "../../../src/commands/local/envelope.js";
import { appIngestUrl } from "../../../src/commands/local/server.js";
import { createLocalControlPlane } from "../../../src/commands/local/control-plane.js";
import { tryListen } from "../../../src/commands/local/server.js";
import {
  LEASE_GRACE_MS,
  createLocalSessionStore,
  SESSION_CHOICE_HEADER,
  SESSION_RETENTION_MS,
} from "../../../src/commands/local/session-store.js";
import { at } from "../../helpers.js";

const CONTROL_TOKEN = "control-token";

function controlHeaders() {
  return { Authorization: `Bearer ${CONTROL_TOKEN}` };
}

describe("Local control plane", () => {
  test("rejects foreign request authorities before exposing daemon discovery", async () => {
    const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
    plane.sessionStore.create({ label: "private", cwd: "/private" });
    await Promise.all(
      [
        "http://attacker.example:8969/stream",
        "http://attacker.example:8969/health",
      ].map(async (url) => {
        const response = await plane.app.request(url);
        await response.body?.cancel();
        expect(response.status).toBe(403);
      }),
    );
    await Promise.all(
      ["localhost", "127.0.0.1", "[::1]"].map(async (hostname) => {
        const response = await plane.app.request(
          `http://${hostname}:8969/stream`,
          {
            headers: { Origin: "https://local.sentry.dev" },
          },
        );
        await response.body?.cancel();
        expect(response.status).toBe(200);
      }),
    );
  });

  test("rejects a foreign Host even when an absolute request target is loopback", async () => {
    const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
    const listening = await tryListen(plane.app, 0, "127.0.0.1");
    try {
      await Promise.all(
        ["/stream", `http://127.0.0.1:${listening.port}/stream`].map(
          async (path) => {
            const status = await new Promise<number>((resolve, reject) => {
              const req = request(
                {
                  hostname: "127.0.0.1",
                  port: listening.port,
                  path,
                  headers: { Host: `attacker.example:${listening.port}` },
                },
                (response) => {
                  resolve(response.statusCode ?? 0);
                  response.destroy();
                },
              );
              req.on("error", reject);
              req.end();
            });
            expect(status).toBe(403);
          },
        ),
      );
    } finally {
      listening.server.closeAllConnections();
      await new Promise<void>((resolve) =>
        listening.server.close(() => resolve()),
      );
    }
  });

  /** Read the next `sentry.local.sessions` event from a daemon `/stream`. */
  async function nextSessionList(
    reader: ReadableStreamDefaultReader<Uint8Array>,
    buffered: { text: string },
  ): Promise<{ sessions: Record<string, unknown>[] }> {
    while (true) {
      const end = buffered.text.indexOf("\n\n");
      if (end !== -1) {
        const frame = buffered.text.slice(0, end);
        buffered.text = buffered.text.slice(end + 2);
        expect(frame).toContain("event: sentry.local.sessions");
        return JSON.parse(at(frame.match(/data: (.+)/)!, 1));
      }
      // oxlint-disable-next-line no-await-in-loop -- reads one SSE frame at a time
      const { value, done } = await reader.read();
      if (done) throw new Error("Session list stream ended");
      buffered.text += new TextDecoder().decode(value);
    }
  }

  test("the daemon's /stream sends the session list to trusted viewers without a control token", async () => {
    const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
    const session = plane.sessionStore.create({ label: "web", cwd: "/web" });
    const controller = new AbortController();
    // The daemon may advertise localhost while the user connects via 127.0.0.1.
    const response = await plane.app.request("http://127.0.0.1:8969/stream", {
      headers: { Origin: "https://local.sentry.dev" },
      signal: controller.signal,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://local.sentry.dev",
    );
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const reader = response.body!.getReader();
    const buffered = { text: "" };
    try {
      const list = await nextSessionList(reader, buffered);
      expect(list.sessions).toEqual([
        expect.objectContaining({
          id: session.id,
          label: "web",
          cwd: "/web",
          state: "open",
          streamUrl: `http://127.0.0.1:8969/stream/${session.id}`,
        }),
      ]);
      expect(JSON.stringify(list)).not.toContain("ingestUrl");
      expect(buffered.text).not.toContain(CONTROL_TOKEN);
    } finally {
      controller.abort();
      await reader.cancel();
    }
    await Promise.all(
      [
        { Origin: "https://evil.example" },
        { Origin: "http://local.sentry.dev.evil.example" },
      ].map(async (headers) => {
        expect((await plane.app.request("/stream", { headers })).status).toBe(
          403,
        );
      }),
    );
    expect(
      (await plane.app.request("/stream", { method: "POST" })).status,
    ).toBe(403);
    const preflight = await plane.app.request("/stream", {
      method: "OPTIONS",
      headers: {
        Origin: "https://local.sentry.dev",
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Private-Network": "true",
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("Access-Control-Allow-Private-Network")).toBe(
      "true",
    );
    // The old address of the session list is gone.
    expect((await plane.app.request("/_local/v1/ui/sessions")).status).toBe(
      401,
    );
  });

  test("the session list updates when a session starts or closes", async () => {
    const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
    const controller = new AbortController();
    const response = await plane.app.request("http://localhost:8969/stream", {
      signal: controller.signal,
    });
    const reader = response.body!.getReader();
    const buffered = { text: "" };
    try {
      expect((await nextSessionList(reader, buffered)).sessions).toEqual([]);
      const created = await (
        await plane.app.request("/_local/v1/sessions", {
          method: "POST",
          headers: controlHeaders(),
          body: JSON.stringify({ label: "web", cwd: "/web" }),
        })
      ).json();
      expect((await nextSessionList(reader, buffered)).sessions).toEqual([
        expect.objectContaining({
          id: created.id,
          state: "open",
          streamUrl: created.streamUrl,
        }),
      ]);
      const closed = plane.sessionStore.close(created.id);
      expect((await nextSessionList(reader, buffered)).sessions).toEqual([
        expect.objectContaining({
          id: created.id,
          state: "retained",
          expiresAt: closed.expiresAt,
        }),
      ]);
    } finally {
      controller.abort();
      await reader.cancel();
    }
  });

  test("session ingest answers like Relay on every ingest path", async () => {
    const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
    const created = await plane.app.request("/_local/v1/sessions", {
      method: "POST",
      headers: controlHeaders(),
      body: JSON.stringify({ label: "phoenix", cwd: "/phoenix" }),
    });
    const { ingestUrl } = await created.json();
    const id = "0b6e5f9cb8d44f4e9a6f3e1c2d7a8b90";
    const envelope = `{"event_id":"${id}"}\n{"type":"event"}\n{"message":"boom"}`;
    for (const url of [
      ingestUrl,
      `${ingestUrl}/stream`,
      `${ingestUrl}/api/0/envelope/`,
      `${ingestUrl}/api/0/envelope`,
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- posts in order into one session buffer
      const response = await plane.app.request(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-sentry-envelope" },
        body: envelope,
      });
      expect(response.status).toBe(200);
      // oxlint-disable-next-line no-await-in-loop -- posts in order into one session buffer
      expect(await response.json()).toEqual({ id });
    }
    const gzipped = await plane.app.request(ingestUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-sentry-envelope",
        "Content-Encoding": "gzip",
      },
      body: gzipSync('{}\n{"type":"log"}\n{"items":[]}'),
    });
    expect(gzipped.status).toBe(200);
    expect(await gzipped.json()).toEqual({});
  });

  test("session ingest answers 200 with the id, and 400 to bodies that are not envelopes", async () => {
    const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
    const created = await plane.app.request("/_local/v1/sessions", {
      method: "POST",
      headers: controlHeaders(),
      body: JSON.stringify({ label: "malformed", cwd: "/malformed" }),
    });
    const { id, ingestUrl } = await created.json();
    const post = (body: string) =>
      plane.app.request(ingestUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-sentry-envelope" },
        body,
      });
    const eventId = "0b6e5f9cb8d44f4e9a6f3e1c2d7a8b90";
    const valid = await post(
      `{"event_id":"${eventId}"}\n{"type":"event"}\n{"message":"ok"}`,
    );
    expect(valid.status).toBe(200);
    expect(await valid.json()).toEqual({ id: eventId });
    await Promise.all(
      ["", '{not json\n{"type":"event"}\n{}'].map(async (body) => {
        const response = await post(body);
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: expect.any(String) });
      }),
    );
    expect(plane.sessionStore.getBuffer(id).read({ all: true })).toHaveLength(
      1,
    );
  });

  test("replaces expired clientId sessions with usable fresh sessions on creation", async () => {
    let now = 1000;
    const sessionStore = createLocalSessionStore({ now: () => now });
    const plane = createLocalControlPlane({
      controlToken: CONTROL_TOKEN,
      sessionStore,
    });
    const create = () =>
      plane.app.request("/_local/v1/sessions", {
        method: "POST",
        headers: controlHeaders(),
        body: JSON.stringify({
          clientId: "retry-key",
          label: "web",
          cwd: "/web",
        }),
      });
    const first = await (await create()).json();
    sessionStore.close(first.id);
    now += SESSION_RETENTION_MS - 1;
    expect(await (await create()).json()).toMatchObject({
      id: first.id,
      state: "retained",
    });
    now += 1;
    const response = await create();
    expect(response.status).toBe(201);
    const replacement = await response.json();
    expect(replacement.id).not.toBe(first.id);
    expect(replacement.state).toBe("open");
    expect(replacement.ingestUrl).not.toBe(first.ingestUrl);
    expect(replacement.streamUrl).not.toBe(first.streamUrl);
    const ingested = await plane.app.request(replacement.ingestUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-sentry-envelope" },
      body: '{}\n{"type":"event"}\n{"event_id":"fresh","message":"fresh capture"}',
    });
    expect(ingested.status).toBe(200);
    expect(
      sessionStore.getBuffer(replacement.id).read({ all: true }),
    ).toHaveLength(1);
    expect(
      (
        await plane.app.request(`/_local/v1/sessions/${replacement.id}`, {
          headers: controlHeaders(),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await plane.app.request(`/_local/v1/sessions/${first.id}`, {
          headers: controlHeaders(),
        })
      ).status,
    ).toBe(404);
    expect(sessionStore.list()).toHaveLength(1);
  });

  test("close and finite replay advertise the original saved deadline after reset", async () => {
    let now = 1000;
    const sessionStore = createLocalSessionStore({ now: () => now });
    const plane = createLocalControlPlane({
      controlToken: CONTROL_TOKEN,
      sessionStore,
    });
    const session = await (
      await plane.app.request("/_local/v1/sessions", {
        method: "POST",
        headers: controlHeaders(),
        body: JSON.stringify({ label: "web", cwd: "/web" }),
      })
    ).json();
    const live = await plane.app.request(session.streamUrl);
    const reading = live.text();
    const closed = sessionStore.close(session.id);
    const metadata = JSON.stringify({
      state: "retained",
      expiresAt: closed.expiresAt,
    });
    expect(await reading).toContain(metadata);
    now += 60_000;
    expect(await (await plane.app.request(session.streamUrl)).text()).toContain(
      metadata,
    );
    sessionStore.reset(session.id);
    expect(await (await plane.app.request(session.streamUrl)).text()).toContain(
      metadata,
    );
    expect(sessionStore.resolve(session.id).expiresAt).toBe(
      1000 + SESSION_RETENTION_MS,
    );
  });

  test("validates retention settings and rejects untrusted scoped mutations", async () => {
    const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
    const created = await plane.app.request("/_local/v1/sessions", {
      method: "POST",
      headers: controlHeaders(),
      body: JSON.stringify({ label: "web", cwd: "/web", maxEnvelopes: 1000 }),
    });
    const session = await created.json();
    expect(session.maxEnvelopes).toBe(1000);
    const path = `/stream/${session.id}/ui/retention`;
    await Promise.all(
      ["https://example.com"].map(async (origin) => {
        const result = await plane.app.request(path, {
          method: "POST",
          headers: { Origin: origin },
          body: JSON.stringify({ maxEnvelopes: 2000 }),
        });
        expect(result.status).toBe(403);
      }),
    );
    const result = await plane.app.request(path, {
      method: "POST",
      headers: { Origin: "http://localhost:5173" },
      body: JSON.stringify({ maxEnvelopes: 2000 }),
    });
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ maxEnvelopes: 2000 });
    const invalid = await plane.app.request(path, {
      method: "POST",
      body: JSON.stringify({ maxEnvelopes: 0 }),
    });
    expect(invalid.status).toBe(400);
    expect(plane.sessionStore.resolve(session.id).maxEnvelopes).toBe(2000);
  });

  test("trusted hosted viewers can update only scoped retention", async () => {
    const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
    const session = plane.sessionStore.create({ label: "web", cwd: "/web" });
    const base = `/stream/${session.id}/ui`;
    // oxlint-disable no-await-in-loop -- each origin updates the session's retention in turn
    for (const origin of [
      "https://local.sentry.dev",
      "https://sentry-local-git-codex-local-session-switcher.sentry.dev",
    ]) {
      const path = `${base}/retention`;
      const preflight = await plane.app.request(path, {
        method: "OPTIONS",
        headers: {
          Origin: origin,
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "content-type",
          "Access-Control-Request-Private-Network": "true",
        },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe(origin);
      expect(
        preflight.headers.get("Access-Control-Allow-Private-Network"),
      ).toBe("true");
      const update = await plane.app.request(path, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: '{"maxEnvelopes":50000}',
      });
      expect(update.status).toBe(200);
      expect(update.headers.get("Access-Control-Allow-Origin")).toBe(origin);
      expect(await update.json()).toMatchObject({ maxEnvelopes: 50000 });
      for (const action of ["reset", "close"]) {
        expect(
          (
            await plane.app.request(`${base}/${action}`, {
              method: "POST",
              headers: { Origin: origin },
            })
          ).status,
        ).toBe(403);
        expect(
          (
            await plane.app.request(`${base}/${action}`, {
              method: "OPTIONS",
              headers: {
                Origin: origin,
                "Access-Control-Request-Method": "POST",
              },
            })
          ).status,
        ).toBe(403);
      }
    }
    // oxlint-enable no-await-in-loop
    await Promise.all(
      [
        "https://evil.example",
        "https://local.sentry.dev.evil.example",
        "http://local.sentry.dev",
      ].map(async (origin) => {
        expect(
          (
            await plane.app.request(`${base}/retention`, {
              method: "POST",
              headers: { Origin: origin },
              body: '{"maxEnvelopes":1000}',
            })
          ).status,
        ).toBe(403);
      }),
    );
    await Promise.all(
      [-1, 0, 1.5, 50001, "1000", null].map(async (value) => {
        const result = await plane.app.request(`${base}/retention`, {
          method: "POST",
          headers: { Origin: "https://local.sentry.dev" },
          body: JSON.stringify({ maxEnvelopes: value }),
        });
        expect(result.status).toBe(400);
      }),
    );
    expect(plane.sessionStore.resolve(session.id).maxEnvelopes).toBe(50000);
  });

  test("resolves a shared session name to its newest open session on every control route", async () => {
    const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
    const older = plane.sessionStore.create({ label: "My App", cwd: "/one" });
    const newer = plane.sessionStore.create({ label: "My App", cwd: "/two" });
    const closed = plane.sessionStore.create({
      label: "My App",
      cwd: "/three",
    });
    plane.sessionStore.close(closed.id);
    await Promise.all(
      (
        [
          ["GET", ""],
          ["GET", "/events"],
          ["GET", "/envelopes"],
          ["GET", "/retention"],
        ] as const
      ).map(async ([method, suffix]) => {
        const response = await plane.app.request(
          `/_local/v1/sessions/My%20App${suffix}`,
          { method, headers: controlHeaders() },
        );
        expect(response.status, suffix).toBeLessThan(300);
        expect(
          JSON.parse(response.headers.get(SESSION_CHOICE_HEADER) ?? "null"),
        ).toEqual({
          id: newer.id,
          others: [{ id: older.id, createdAt: older.createdAt }],
        });
      }),
    );
    const viewed = await plane.app.request("/_local/v1/sessions/My%20App", {
      headers: controlHeaders(),
    });
    await expect(viewed.json()).resolves.toMatchObject({ id: newer.id });
    const byId = await plane.app.request(`/_local/v1/sessions/${older.id}`, {
      headers: controlHeaders(),
    });
    expect(byId.status).toBe(200);
    expect(byId.headers.get(SESSION_CHOICE_HEADER)).toBeNull();
    expect(
      (
        await plane.app.request("/_local/v1/sessions/missing", {
          headers: controlHeaders(),
        })
      ).status,
    ).toBe(404);

    plane.sessionStore.close(newer.id);
    const remaining = await plane.app.request("/_local/v1/sessions/My%20App", {
      headers: controlHeaders(),
    });
    expect(remaining.headers.get(SESSION_CHOICE_HEADER)).toBeNull();
    await expect(remaining.json()).resolves.toMatchObject({
      id: older.id,
      state: "open",
    });
  });

  test("refuses to change a session by a name that several open sessions share", async () => {
    const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
    const older = plane.sessionStore.create({ label: "p", cwd: "/one" });
    const newer = plane.sessionStore.create({ label: "p", cwd: "/two" });
    await Promise.all(
      (
        [
          ["/close", "{}"],
          ["/reset", "{}"],
          ["/retention", JSON.stringify({ maxEnvelopes: 10 })],
        ] as const
      ).map(async ([suffix, body]) => {
        const response = await plane.app.request(
          `/_local/v1/sessions/p${suffix}`,
          {
            method: "POST",
            headers: {
              ...controlHeaders(),
              "Content-Type": "application/json",
            },
            body,
          },
        );
        expect(response.status, suffix).toBe(409);
        expect(response.headers.get(SESSION_CHOICE_HEADER)).toBeNull();
        await expect(response.json()).resolves.toMatchObject({
          code: "ambiguous_session",
          reference: "p",
          sessionIds: [newer.id, older.id],
          sessions: [
            { id: newer.id, state: "open", createdAt: newer.createdAt },
            { id: older.id, state: "open", createdAt: older.createdAt },
          ],
        });
      }),
    );
    // A stream capability alone must not reveal the other sessions.
    const viewer = await plane.app.request(`/stream/p/ui/close`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    expect(viewer.status).toBe(409);
    const viewerBody: Record<string, unknown> = await viewer.json();
    expect(viewerBody).toMatchObject({ code: "ambiguous_session" });
    expect(viewerBody).not.toHaveProperty("sessionIds");
    expect(viewerBody).not.toHaveProperty("sessions");
    expect(JSON.stringify(viewerBody)).not.toContain(older.id);

    expect(plane.sessionStore.resolve(newer.id)).toMatchObject({
      state: "open",
      maxEnvelopes: newer.maxEnvelopes,
    });
    expect(plane.sessionStore.resolve(older.id).state).toBe("open");

    const byId = await plane.app.request(
      `/_local/v1/sessions/${newer.id}/close`,
      {
        method: "POST",
        headers: controlHeaders(),
      },
    );
    expect(byId.status).toBe(200);
    const byName = await plane.app.request("/_local/v1/sessions/p/close", {
      method: "POST",
      headers: controlHeaders(),
    });
    await expect(byName.json()).resolves.toMatchObject({
      id: older.id,
      state: "retained",
    });
  });

  test("caps the sessions it names when many open sessions share a name", async () => {
    const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
    const sessions = Array.from({ length: 300 }, () =>
      plane.sessionStore.create({ label: "busy", cwd: "/busy" }),
    );
    const response = await plane.app.request("/_local/v1/sessions/busy", {
      headers: controlHeaders(),
    });
    expect(response.status).toBe(200);
    const header = response.headers.get(SESSION_CHOICE_HEADER) ?? "";
    expect(header.length).toBeLessThan(1024);
    const choice = JSON.parse(header) as {
      id: string;
      others: { id: string }[];
      more: number;
    };
    expect(choice.id).toBe(sessions.at(-1)?.id);
    expect(choice.others).toHaveLength(5);
    expect(choice.more).toBe(294);
  });

  test("creates isolated sessions through its authenticated control API", async () => {
    const controlPlane = createLocalControlPlane({
      controlToken: CONTROL_TOKEN,
    });

    const created = await controlPlane.app.request("/_local/v1/sessions", {
      method: "POST",
      headers: { ...controlHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ label: "web", cwd: "/work/web" }),
    });

    expect(created.status).toBe(201);
    const session = (await created.json()) as {
      id: string;
      label: string;
      ingestUrl: string;
      streamUrl: string;
    };
    expect(session.label).toBe("web");
    // One short URL takes envelopes and serves the stream.
    expect(session.streamUrl).toBe(
      `http://localhost:8969/stream/${session.id}`,
    );
    expect(session.ingestUrl).toBe(session.streamUrl);

    const sessions = await controlPlane.app.request("/_local/v1/sessions", {
      headers: controlHeaders(),
    });
    await expect(sessions.json()).resolves.toMatchObject({
      sessions: [{ id: session.id, label: "web", state: "open" }],
    });
  });

  test("refuses session streams to other websites", async () => {
    const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
    const created = await plane.app.request("/_local/v1/sessions", {
      method: "POST",
      headers: { ...controlHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ label: "web", cwd: "/work/web" }),
    });
    const { id } = (await created.json()) as { id: string };
    await Promise.all(
      [`/stream/${id}`, "/stream/web"]
        .flatMap((path) =>
          ["https://evil.example", "null"].map((origin) => ({ path, origin })),
        )
        .map(async ({ path, origin }) => {
          const response = await plane.app.request(path, {
            headers: { Origin: origin },
          });
          expect(response.status, `${origin} ${path}`).toBe(403);
        }),
    );
  });

  test("lets runs join the open session with their name and closes it after the last leaves", async () => {
    const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
    const join = async () => {
      const response = await plane.app.request("/_local/v1/sessions", {
        method: "POST",
        headers: { ...controlHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ label: "web", cwd: "/work/web", reuse: true }),
      });
      return {
        status: response.status,
        body: (await response.json()) as {
          id: string;
          reused: boolean;
          leaseId: string;
        },
      };
    };
    const release = ({ id, leaseId }: { id: string; leaseId: string }) =>
      plane.app.request(`/_local/v1/sessions/${id}/release`, {
        method: "POST",
        headers: { ...controlHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ leaseId }),
      });

    const first = await join();
    const second = await join();
    expect(first).toMatchObject({ status: 201, body: { reused: false } });
    expect(second).toMatchObject({
      status: 200,
      body: { id: first.body.id, reused: true },
    });
    await expect((await release(first.body)).json()).resolves.toMatchObject({
      state: "open",
    });
    await expect((await release(second.body)).json()).resolves.toMatchObject({
      state: "retained",
    });
    expect((await join()).body.id).not.toBe(first.body.id);
    expect(plane.sessionStore.choose("web").others).toEqual([]);
  });

  test("a release that discards an empty session keeps an ingest that is still decoding", async () => {
    const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
    const listening = await tryListen(plane.app, 0, "127.0.0.1");
    const base = `http://127.0.0.1:${listening.port}`;
    const send = (
      path: string,
      headers: Record<string, string>,
      body?: string | Buffer,
    ) => {
      let resolveStatus: (status: number) => void = () => {};
      const status = new Promise<number>((resolve) => {
        resolveStatus = resolve;
      });
      const req = request(
        `${base}${path}`,
        { method: "POST", headers },
        (response) => {
          response.resume();
          response.on("end", () => resolveStatus(response.statusCode ?? 0));
        },
      );
      req.on("error", () => resolveStatus(0));
      if (body !== undefined) req.end(body);
      return { req, status };
    };
    try {
      const created = await plane.app.request(`${base}/_local/v1/sessions`, {
        method: "POST",
        headers: { ...controlHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ label: "web", cwd: "/work/web", reuse: true }),
      });
      const session = (await created.json()) as {
        id: string;
        leaseId: string;
        ingestUrl: string;
      };

      // The app's last delivery is already admitted and decoding when the
      // failed run gives the session back.
      const attachment = Buffer.alloc(24 * 1024 * 1024);
      const envelope = gzipSync(
        Buffer.concat([
          Buffer.from(
            '{"event_id":"6f0c4a8bbd8f4c4ea0e6dfd3cf2f6a3e"}\n{"type":"event"}\n{"message":"last words"}\n' +
              `{"type":"attachment","length":${attachment.length},"filename":"dump.bin"}\n`,
          ),
          attachment,
        ]),
      );
      const ingest = send(
        new URL(session.ingestUrl).pathname,
        {
          "Content-Type": "application/x-sentry-envelope",
          "Content-Encoding": "gzip",
        },
        envelope,
      );
      await new Promise((resolve) => setTimeout(resolve, 5));
      const release = send(
        `/_local/v1/sessions/${session.id}/release`,
        { ...controlHeaders(), "Content-Type": "application/json" },
        JSON.stringify({ leaseId: session.leaseId, discardIfEmpty: true }),
      );

      expect(await ingest.status).toBe(200);
      expect(await release.status).toBe(200);
      expect(plane.sessionStore.resolve(session.id).state).toBe("retained");
      expect(
        plane.sessionStore.getBuffer(session.id).read({ all: true }),
      ).toHaveLength(1);
    } finally {
      listening.server.closeAllConnections();
      listening.server.close();
    }
  });

  test("ends a run's lease once its stream stays disconnected, not on a reconnect", async () => {
    let now = 1000;
    const plane = createLocalControlPlane({
      controlToken: CONTROL_TOKEN,
      sessionStore: createLocalSessionStore({ now: () => now }),
    });
    const response = await plane.app.request("/_local/v1/sessions", {
      method: "POST",
      headers: { ...controlHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ label: "web", cwd: "/work/web", reuse: true }),
    });
    const session = (await response.json()) as {
      id: string;
      leaseId: string;
      streamUrl: string;
    };
    const stream = new URL(session.streamUrl);
    stream.searchParams.set("lease", session.leaseId);
    const tail = async () => {
      const controller = new AbortController();
      const opened = await plane.app.request(
        `${stream.pathname}${stream.search}`,
        { signal: controller.signal },
      );
      const reader = opened.body!.getReader();
      await reader.read();
      return async () => {
        controller.abort();
        await reader.cancel();
      };
    };
    const state = () => plane.sessionStore.resolve(session.id).state;

    // A dropped stream that the run reconnects keeps the session open.
    const first = await tail();
    await first();
    now += LEASE_GRACE_MS - 1;
    const second = await tail();
    now += LEASE_GRACE_MS;
    plane.sessionStore.pruneExpired();
    expect(state()).toBe("open");

    // A killed run never calls release and never reconnects.
    await second();
    await vi.waitFor(() => {
      now += LEASE_GRACE_MS;
      plane.sessionStore.pruneExpired();
      expect(state()).toBe("retained");
    });
  });

  test("gives a session a DSN that SDKs without Spotlight support can send to", async () => {
    const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
    const created = await plane.app.request("/_local/v1/sessions", {
      method: "POST",
      headers: { ...controlHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ label: "go", cwd: "/work/go" }),
    });
    const session = (await created.json()) as {
      id: string;
      ingestUrl: string;
      dsn: string;
    };
    const viewed = (await (
      await plane.app.request(`/_local/v1/sessions/${session.id}`, {
        headers: controlHeaders(),
      })
    ).json()) as { dsn: string };
    expect(viewed.dsn).toBe(session.dsn);

    // An SDK keeps the key out of the URL and posts to
    // `<origin><path>/api/<project>/envelope/`.
    const dsn = new URL(session.dsn);
    expect(dsn.username).toBe("key");
    expect(dsn.host).toBe("127.0.0.1:8969");
    expect(dsn.pathname).toBe(`${new URL(session.ingestUrl).pathname}/0`);
    const envelopeUrl = `${dsn.origin}${dsn.pathname.slice(0, -"/0".length)}/api/0/envelope/`;
    const response = await plane.app.request(envelopeUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-sentry-envelope" },
      body: '{}\n{"type":"event"}\n{"message":"from go"}',
    });
    expect(response.status).toBe(200);
    expect(
      plane.sessionStore.getBuffer(session.id).read({ all: true }),
    ).toHaveLength(1);
  });

  test("records which app sent a session envelope from its ingest path", async () => {
    const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
    const created = await plane.app.request("/_local/v1/sessions", {
      method: "POST",
      headers: { ...controlHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ label: "web", cwd: "/work/web" }),
    });
    const { id, ingestUrl } = (await created.json()) as {
      id: string;
      ingestUrl: string;
    };
    const appUrl = appIngestUrl(ingestUrl, "my api");
    // PHP's transport adds `/stream`; the rest is what SDKs build from a DSN.
    for (const url of [
      appUrl,
      `${appUrl}/stream`,
      `${appUrl}/api/0/envelope/`,
      ingestUrl,
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- posts in order into one session
      const response = await plane.app.request(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-sentry-envelope" },
        // An envelope can't name its sender itself.
        body: '{"__sentry_local_app":"other"}\n{"type":"event"}\n{"message":"hi"}',
      });
      expect(response.status).toBe(200);
    }
    expect(
      plane.sessionStore
        .getBuffer(id)
        .read({ all: true })
        .map((container) =>
          envelopeSender(container.getParsedEnvelope()?.envelope[0] ?? {}),
        ),
    ).toEqual([undefined, "my api", "my api", "my api"]);
  });

  test("records both the process and the app of a run from its ingest path", async () => {
    const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
    const { id } = plane.sessionStore.create({ label: "web", cwd: "/work" });
    // Two runs can share a session and name a process alike.
    const appUrl = appIngestUrl(`/stream/${id}/process/api`, "run-api");
    for (const [url, contentType, body] of [
      [appUrl, "application/x-sentry-envelope", '{}\n{"type":"event"}\n{}'],
      [
        `${appUrl}/v1/logs`,
        "application/json",
        '{"resourceLogs":[{"scopeLogs":[{"logRecords":[{"body":{"stringValue":"hi"}}]}]}]}',
      ],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- posts in order into one session
      const response = await plane.app.request(url, {
        method: "POST",
        headers: { "Content-Type": contentType },
        body,
      });
      expect(response.status).toBe(200);
    }
    expect(
      plane.sessionStore
        .getBuffer(id)
        .read({ all: true })
        .map((container) => {
          const parsed = container.getParsedEnvelope();
          return [parsed?.process, envelopeSender(parsed?.envelope[0] ?? {})];
        }),
    ).toEqual([
      ["api", "run-api"],
      ["api", "run-api"],
    ]);
  });

  test("does not expose the session registry without the control capability", async () => {
    const controlPlane = createLocalControlPlane({
      controlToken: CONTROL_TOKEN,
    });

    const response = await controlPlane.app.request("/_local/v1/sessions");

    expect(response.status).toBe(401);
  });

  test("accepts envelopes at the session ingest URL and 404s an unknown session", async () => {
    const controlPlane = createLocalControlPlane({
      controlToken: CONTROL_TOKEN,
    });
    const created = await controlPlane.app.request("/_local/v1/sessions", {
      method: "POST",
      headers: { ...controlHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ label: "web", cwd: "/work/web" }),
    });
    const session = (await created.json()) as { id: string; ingestUrl: string };
    const envelope =
      '{"sdk":{"name":"sentry.node"}}\n{"type":"event"}\n{"message":"isolated"}';

    const ingested = await controlPlane.app.request(session.ingestUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-sentry-envelope" },
      body: envelope,
    });
    expect(ingested.status).toBe(200);
    expect(
      controlPlane.sessionStore.getBuffer(session.id).read({ all: true }),
    ).toHaveLength(1);

    const unknown = await controlPlane.app.request(
      session.ingestUrl.replace(session.id, "missing"),
      { method: "POST", body: envelope },
    );
    expect(unknown.status).toBe(404);
  });

  test("accepts Spotlight /stream and DSN envelope posts under the ingest URL", async () => {
    const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
    const session = plane.sessionStore.create({ label: "php", cwd: "/work" });
    const ingest = `/stream/${session.id}`;
    const envelope =
      '{"sdk":{"name":"sentry.php"}}\n{"type":"event"}\n{"message":"hi"}';
    const post = (path: string, headers: Record<string, string> = {}) =>
      plane.app.request(path, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-sentry-envelope",
          ...headers,
        },
        body: envelope,
      });

    // PHP posts to `<SENTRY_SPOTLIGHT>/stream`; Go, Rust, PHP and Ruby build
    // `<dsn path>/api/<project>/envelope/` from a DSN.
    // oxlint-disable no-await-in-loop -- posts in order into one session buffer
    for (const suffix of ["/stream", "/api/0/envelope/", "/api/0/envelope"]) {
      expect((await post(`${ingest}${suffix}`)).status).toBe(200);
      expect(
        (
          await post(`${ingest}${suffix}`, {
            Origin: "https://example.com",
          })
        ).status,
      ).toBe(403);
    }
    // oxlint-enable no-await-in-loop
    expect(
      plane.sessionStore.getBuffer(session.id).read({ all: true }),
    ).toHaveLength(3);
  });

  test("drops the DSN, which only points back at the session, from envelope headers", async () => {
    const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
    const session = plane.sessionStore.create({ label: "go", cwd: "/work" });
    const base = `http://127.0.0.1:8969/stream/${session.id}`;
    const item = '{"message":"hi"}';
    // A distinct event ID each, so the receiver keeps both.
    const envelope = (eventId: string) =>
      [
        JSON.stringify({
          event_id: eventId,
          dsn: `http://local@127.0.0.1:8969/stream/${session.id}/0`,
          sdk: { name: "sentry.go" },
        }),
        `{"type":"event","length":${item.length}}`,
        item,
      ].join("\n");
    // PHP and Ruby compress their requests.
    for (const [body, headers] of [
      [envelope("dsn-header"), {}],
      [gzipSync(envelope("dsn-header-gzip")), { "Content-Encoding": "gzip" }],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- posts in order into one session buffer
      const posted = await plane.app.request(`${base}/api/0/envelope/`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-sentry-envelope",
          ...headers,
        },
        body,
      });
      expect(posted.status).toBe(200);
    }

    const stored = plane.sessionStore
      .getBuffer(session.id)
      .read({ all: true })
      .map((container) => container.getData().toString("utf8"));
    expect(stored).toHaveLength(2);
    for (const data of stored) {
      expect(data).not.toContain("local@127.0.0.1");
      expect(data).toContain('"event_id":"dsn-header');
      expect(data.endsWith(`\n${item}`)).toBe(true);
    }

    const controller = new AbortController();
    const response = await plane.app.request(base, {
      signal: controller.signal,
    });
    const reader = response.body!.getReader();
    let streamed = "";
    try {
      while ((streamed.match(/dsn-header/g) ?? []).length < 2)
        // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
        streamed += new TextDecoder().decode((await reader.read()).value);
    } finally {
      controller.abort();
      await reader.cancel();
    }
    expect(streamed).not.toContain("local@127.0.0.1");
  });

  test("protects session ingestion from remote browser writes", async () => {
    const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
    const session = plane.sessionStore.create({
      label: "sdk",
      cwd: "/work/sdk",
    });
    const path = `/stream/${session.id}`;
    await Promise.all(
      ["https://example.com"].map(async (origin) => {
        expect(
          (
            await plane.app.request(path, {
              method: "POST",
              headers: { Origin: origin },
            })
          ).status,
        ).toBe(403);
        expect(
          (
            await plane.app.request(path, {
              method: "OPTIONS",
              headers: {
                Origin: origin,
                "Access-Control-Request-Method": "POST",
              },
            })
          ).status,
        ).toBe(403);
      }),
    );
    const preflight = await plane.app.request(path, {
      method: "OPTIONS",
      headers: {
        Origin: "http://localhost:5173",
        "Access-Control-Request-Method": "POST",
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(
      "http://localhost:5173",
    );
  });

  test("rejects remote browser writes through the legacy scoped stream route", async () => {
    const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
    const session = plane.sessionStore.create({ label: "web", cwd: "/web" });
    const path = `/stream/${session.id}?sentry_client=sentry.javascript.browser/10.0`;
    await Promise.all(
      ["https://example.com", "https://local.sentry.dev"].map(
        async (origin) => {
          const response = await plane.app.request(path, {
            method: "POST",
            headers: { Origin: origin, "Content-Type": "text/plain" },
            body: '{"event_id":"origin-test"}\n{"type":"event"}\n{"message":"forged"}',
          });
          expect(response.status).toBe(403);
          expect(
            plane.sessionStore.getBuffer(session.id).read({ all: true }),
          ).toHaveLength(0);
          expect(
            (
              await plane.app.request(path, {
                method: "OPTIONS",
                headers: {
                  Origin: origin,
                  "Access-Control-Request-Method": "POST",
                },
              })
            ).status,
          ).toBe(403);
        },
      ),
    );
  });

  test("streams a session to subscribers and 404s an unknown session", async () => {
    const controlPlane = createLocalControlPlane({
      controlToken: CONTROL_TOKEN,
    });
    const created = await controlPlane.app.request("/_local/v1/sessions", {
      method: "POST",
      headers: { ...controlHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ label: "web", cwd: "/work/web" }),
    });
    const session = (await created.json()) as {
      id: string;
      streamUrl: string;
    };

    const unknown = await controlPlane.app.request(
      session.streamUrl.replace(session.id, "missing"),
    );
    expect(unknown.status).toBe(404);

    const stream = await controlPlane.app.request(session.streamUrl);
    expect(stream.status).toBe(200);
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    await stream.body?.cancel();
  });

  test("an open session's stream sends its lifecycle event after replaying retained envelopes", async () => {
    const controlPlane = createLocalControlPlane({
      controlToken: CONTROL_TOKEN,
    });
    const created = await controlPlane.app.request("/_local/v1/sessions", {
      method: "POST",
      headers: { ...controlHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ label: "web", cwd: "/work/web" }),
    });
    const session = (await created.json()) as {
      ingestUrl: string;
      streamUrl: string;
    };
    for (const id of ["event-1", "event-2"]) {
      // oxlint-disable-next-line no-await-in-loop -- keeps arrival order
      await controlPlane.app.request(session.ingestUrl, {
        method: "POST",
        body: `{"event_id":"${id}"}\n{"type":"event"}\n{"message":"${id}"}`,
      });
    }

    const stream = await controlPlane.app.request(session.streamUrl);
    const reader = stream.body!.getReader();
    const events: string[] = [];
    let text = "";
    while (!events.includes("sentry.local.session")) {
      // oxlint-disable-next-line no-await-in-loop -- reads one SSE chunk at a time
      const { value, done } = await reader.read();
      if (done) throw new Error("Session stream ended");
      text += new TextDecoder().decode(value);
      for (let end = text.indexOf("\n\n"); end !== -1;) {
        const type = text.slice(0, end).match(/^event: (.+)$/m)?.[1];
        if (type) events.push(type);
        text = text.slice(end + 2);
        end = text.indexOf("\n\n");
      }
    }
    await reader.cancel();

    expect(events).toEqual([
      "application/x-sentry-envelope",
      "application/x-sentry-envelope",
      "sentry.local.session",
    ]);
  });

  test("indexes decoded events by their Sentry event ID", async () => {
    const controlPlane = createLocalControlPlane({
      controlToken: CONTROL_TOKEN,
    });
    const created = await controlPlane.app.request("/_local/v1/sessions", {
      method: "POST",
      headers: { ...controlHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ label: "web", cwd: "/work/web" }),
    });
    const session = (await created.json()) as { id: string; ingestUrl: string };
    await controlPlane.app.request(session.ingestUrl, {
      method: "POST",
      body: '{"event_id":"event-123"}\n{"type":"event"}\n{"message":"isolated"}',
    });

    const listed = await controlPlane.app.request(
      `/_local/v1/sessions/${session.id}/events`,
      { headers: controlHeaders() },
    );
    await expect(listed.json()).resolves.toMatchObject({
      events: [{ eventId: "event-123" }],
    });
    const viewed = await controlPlane.app.request(
      `/_local/v1/sessions/${session.id}/events/event-123`,
      { headers: controlHeaders() },
    );
    expect(viewed.status).toBe(200);
  });

  test("lists a session's traces and opens one by a prefix of its ID", async () => {
    const controlPlane = createLocalControlPlane({
      controlToken: CONTROL_TOKEN,
    });
    const created = await controlPlane.app.request("/_local/v1/sessions", {
      method: "POST",
      headers: { ...controlHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ label: "web", cwd: "/work/web" }),
    });
    const session = (await created.json()) as { id: string; ingestUrl: string };
    const traceId = "0123456789abcdef0123456789abcdef";
    const transaction = {
      type: "transaction",
      transaction: "GET /orders",
      start_timestamp: 1_700_000_000,
      timestamp: 1_700_000_001,
      contexts: {
        trace: { trace_id: traceId, span_id: "root", op: "http.server" },
      },
      spans: [
        {
          span_id: "child",
          parent_span_id: "root",
          op: "db",
          description: "SELECT 1",
          start_timestamp: 1_700_000_000.1,
          timestamp: 1_700_000_000.9,
          status: "internal_error",
        },
      ],
    };
    await controlPlane.app.request(session.ingestUrl, {
      method: "POST",
      body: `{"event_id":"t1"}\n{"type":"transaction"}\n${JSON.stringify(transaction)}`,
    });
    const tracesPath = `/_local/v1/sessions/${session.id}/traces`;

    const listed = await controlPlane.app.request(tracesPath, {
      headers: controlHeaders(),
    });
    await expect(listed.json()).resolves.toEqual({
      traces: [
        expect.objectContaining({
          traceId,
          root: "GET /orders",
          spanCount: 2,
          failedSpanCount: 1,
        }),
      ],
    });

    const viewed = await controlPlane.app.request(
      `${tracesPath}/${traceId.slice(0, 8)}`,
      { headers: controlHeaders() },
    );
    await expect(viewed.json()).resolves.toMatchObject({
      traceId,
      spans: [
        {
          span_id: "root",
          children: [{ span_id: "child", status: "internal_error" }],
        },
      ],
    });

    const missing = await controlPlane.app.request(`${tracesPath}/ffffffff`, {
      headers: controlHeaders(),
    });
    expect(missing.status).toBe(404);
  });

  test("gives each replay segment its own event ID", async () => {
    const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
    const session = plane.sessionStore.create({ label: "web", cwd: "/web" });
    const replayId = "5c3b1e7a9d2f4e6a8b0c1d2e3f4a5b6c";
    // @sentry/browser sends every replay segment with the replay ID as the
    // envelope event_id.
    for (const segmentId of [0, 1]) {
      // oxlint-disable-next-line no-await-in-loop -- posts in order into one session buffer
      const response = await plane.app.request(`/stream/${session.id}`, {
        method: "POST",
        body: [
          { event_id: replayId, sent_at: "2026-11-17T20:25:06.000Z" },
          { type: "replay_event" },
          {
            type: "replay_event",
            replay_id: replayId,
            event_id: replayId,
            segment_id: segmentId,
            timestamp: 1_794_947_106 + segmentId,
          },
          { type: "replay_recording", length: 2 },
          "[]",
        ]
          .map((line) =>
            typeof line === "string" ? line : JSON.stringify(line),
          )
          .join("\n"),
      });
      expect(response.status).toBe(200);
    }

    const listed = await plane.app.request(
      `/_local/v1/sessions/${session.id}/events`,
      { headers: controlHeaders() },
    );
    const { events } = (await listed.json()) as {
      events: { eventId: string; envelopeId: string }[];
    };
    expect(events).toHaveLength(2);
    const ids = events.map((event) => event.eventId);
    expect(new Set(ids).size).toBe(2);
    await Promise.all(
      events.map(async (event) => {
        const viewed = await plane.app.request(
          `/_local/v1/sessions/${session.id}/events/${encodeURIComponent(event.eventId)}`,
          { headers: controlHeaders() },
        );
        expect(viewed.status).toBe(200);
        await expect(viewed.json()).resolves.toMatchObject({
          envelopeId: event.envelopeId,
        });
      }),
    );
  });

  test("summarizes each listed event so agents can skip per-event views", async () => {
    const traceId = "4c79f60c11214eb38604f4ae0781bfb2";
    const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
    const session = plane.sessionStore.create({ label: "sdk", cwd: "/sdk" });
    const send = async (...lines: unknown[]) => {
      const response = await plane.app.request(`/stream/${session.id}`, {
        method: "POST",
        body: lines.map((line) => JSON.stringify(line)).join("\n"),
      });
      expect(response.status).toBe(200);
    };
    const before = Date.now();

    // sentry-python: logging.error("Payment failed for order %s", 42)
    await send(
      { event_id: "9ec79c33ec9942ab8353589fcb2e04dc" },
      { type: "event" },
      {
        level: "error",
        logger: "shop.payments",
        logentry: {
          message: "Payment failed for order %s",
          params: [42],
          formatted: "Payment failed for order 42",
        },
        platform: "python",
        timestamp: "2026-11-17T10:00:00.100000Z",
        contexts: { trace: { trace_id: traceId, span_id: "a7e1f3b5c9d2e4f6" } },
      },
    );
    // JavaScript SDK 11: captureMessage with a synthetic stack, no exception type
    await send(
      {
        event_id: "b1c2d3e4f5a64b7c8d9e0f1a2b3c4d5e",
        trace: { trace_id: traceId },
      },
      { type: "event" },
      {
        level: "warning",
        message: "Hello from captureMessage",
        exception: {
          values: [
            {
              value: "Hello from captureMessage",
              mechanism: { type: "generic", synthetic: true },
            },
          ],
        },
        platform: "javascript",
        timestamp: 1_794_045_602.5,
      },
    );
    // An exception thrown in a Node.js route handler
    await send(
      { event_id: "d1e2f3a4b5c64d7e8f9a0b1c2d3e4f5a" },
      { type: "event" },
      {
        level: "error",
        exception: {
          values: [{ type: "TypeError", value: "x is not a function" }],
        },
        platform: "node",
        timestamp: 1_794_045_603,
        contexts: { trace: { trace_id: traceId, span_id: "d4e5f6a7b8c9d0e1" } },
      },
    );
    await send(
      { event_id: "f1e2d3c4b5a64f7e8d9c0b1a2f3e4d5c" },
      { type: "transaction" },
      {
        transaction: "GET /api/users",
        start_timestamp: 1_794_045_603,
        timestamp: 1_794_045_604,
        contexts: { trace: { trace_id: traceId, span_id: "e5f6a7b8c9d0e1f2" } },
      },
    );
    await send(
      { sdk: { name: "sentry.python.flask" } },
      { type: "log", item_count: 2 },
      {
        items: [
          {
            timestamp: 1_794_045_605,
            trace_id: traceId,
            level: "info",
            body: '"GET /boom HTTP/1.1" 500 -',
          },
          { timestamp: 1_794_045_605.1, level: "error", body: "boom" },
        ],
      },
    );
    await send(
      { sdk: { name: "sentry.javascript.node" } },
      { type: "session" },
      {
        sid: "7c0ab2b2a4b74bb9b9b5e5c6b1d2e3f4",
        status: "exited",
        started: "2026-11-17T10:00:00.000Z",
        timestamp: "2026-11-17T10:00:06.000Z",
      },
    );

    const received = Date.now();
    const list = async () => {
      const listed = await plane.app.request(
        `/_local/v1/sessions/${session.id}/events`,
        { headers: controlHeaders() },
      );
      return ((await listed.json()) as { events: Record<string, unknown>[] })
        .events;
    };
    const events = await list();
    expect(events.map(({ receivedAt: _, ...event }) => event)).toEqual([
      {
        envelopeId: expect.any(String),
        eventId: "9ec79c33ec9942ab8353589fcb2e04dc",
        itemTypes: ["event"],
        type: "message",
        level: "error",
        title: "Payment failed for order 42",
        timestamp: "2026-11-17T10:00:00.100Z",
        traceId,
      },
      {
        envelopeId: expect.any(String),
        eventId: "b1c2d3e4f5a64b7c8d9e0f1a2b3c4d5e",
        itemTypes: ["event"],
        type: "message",
        level: "warning",
        title: "Hello from captureMessage",
        timestamp: "2026-11-07T10:00:02.500Z",
        traceId,
      },
      {
        envelopeId: expect.any(String),
        eventId: "d1e2f3a4b5c64d7e8f9a0b1c2d3e4f5a",
        itemTypes: ["event"],
        type: "error",
        level: "error",
        title: "TypeError: x is not a function",
        timestamp: "2026-11-07T10:00:03.000Z",
        traceId,
      },
      {
        envelopeId: expect.any(String),
        eventId: "f1e2d3c4b5a64f7e8d9c0b1a2f3e4d5c",
        itemTypes: ["transaction"],
        type: "transaction",
        title: "GET /api/users",
        timestamp: "2026-11-07T10:00:04.000Z",
        traceId,
      },
      {
        envelopeId: expect.any(String),
        eventId: expect.any(String),
        itemTypes: ["log"],
        type: "log",
        level: "error",
        title: "boom",
        timestamp: "2026-11-07T10:00:05.100Z",
        traceId,
        count: 2,
      },
      {
        envelopeId: expect.any(String),
        eventId: expect.any(String),
        itemTypes: ["session"],
        type: "session",
        title: "exited",
        timestamp: "2026-11-17T10:00:06.000Z",
      },
    ]);
    for (const event of events) {
      const receivedAt = Date.parse(String(event["receivedAt"]));
      expect(receivedAt).toBeGreaterThanOrEqual(before);
      expect(receivedAt).toBeLessThanOrEqual(received);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await list()).toEqual(events);

    const viewed = await plane.app.request(
      `/_local/v1/sessions/${session.id}/events/d1e2f3a4b5c64d7e8f9a0b1c2d3e4f5a`,
      { headers: controlHeaders() },
    );
    await expect(viewed.json()).resolves.toMatchObject({
      type: "error",
      title: "TypeError: x is not a function",
      receivedAt: expect.any(String),
      envelope: expect.any(Array),
    });
  });

  test.each([
    [
      { sdk: { name: "sentry.node" } },
      { type: "event", event_id: "item-id" },
      { event_id: "payload-id" },
      "item-id",
    ],
    [{}, { type: "transaction" }, { event_id: "payload-id" }, "payload-id"],
    [
      { event_id: "header-id" },
      { type: "event", event_id: "item-id" },
      { event_id: "payload-id" },
      "header-id",
    ],
  ])(
    "indexes SDK item IDs with envelope-header precedence",
    async (header, item, payload, eventId) => {
      const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
      const session = plane.sessionStore.create({ label: "sdk", cwd: "/sdk" });
      const response = await plane.app.request(`/stream/${session.id}`, {
        method: "POST",
        body: [header, item, payload]
          .map((value) => JSON.stringify(value))
          .join("\n"),
      });
      expect(response.status).toBe(200);
      const listed = await plane.app.request(
        `/_local/v1/sessions/${session.id}/events`,
        { headers: controlHeaders() },
      );
      await expect(listed.json()).resolves.toMatchObject({
        events: [{ eventId }],
      });
      const viewed = await plane.app.request(
        `/_local/v1/sessions/${session.id}/events/${eventId}`,
        { headers: controlHeaders() },
      );
      expect(viewed.status).toBe(200);
      const data = await viewed.json();
      expect(data.envelopeId).toBeTruthy();
      const raw = await plane.app.request(
        `/_local/v1/sessions/${session.id}/envelopes/${data.envelopeId}`,
        { headers: controlHeaders() },
      );
      expect(raw.status).toBe(200);
    },
  );

  test("permits browser preflight only from a loopback development origin", async () => {
    const controlPlane = createLocalControlPlane({
      controlToken: CONTROL_TOKEN,
    });
    const created = await controlPlane.app.request("/_local/v1/sessions", {
      method: "POST",
      headers: { ...controlHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ label: "web", cwd: "/work/web" }),
    });
    const session = (await created.json()) as { ingestUrl: string };
    const response = await controlPlane.app.request(session.ingestUrl, {
      method: "OPTIONS",
      headers: {
        Origin: "http://localhost:5173",
        "Access-Control-Request-Method": "POST",
      },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe(
      "http://localhost:5173",
    );
  });

  test("acknowledges a daemon stop request before closing its listener", async () => {
    const controlPlane = createLocalControlPlane({
      controlToken: CONTROL_TOKEN,
      onStop: () => {
        listening.server.closeAllConnections();
        listening.server.close();
      },
    });
    const listening = await tryListen(controlPlane.app, 0, "127.0.0.1");

    const statusCode = await new Promise<number>((resolve, reject) => {
      const stopRequest = request(
        `http://127.0.0.1:${listening.port}/_local/v1/daemon/stop`,
        { method: "POST", headers: controlHeaders() },
        (response) => {
          response.resume();
          response.on("end", () => resolve(response.statusCode ?? 0));
        },
      );
      stopRequest.on("error", reject);
      stopRequest.end();
    });
    expect(statusCode).toBe(202);
  });

  test("lets a loopback UI reset and close only its scoped session", async () => {
    const controlPlane = createLocalControlPlane({
      controlToken: CONTROL_TOKEN,
    });
    const created = await controlPlane.app.request("/_local/v1/sessions", {
      method: "POST",
      headers: { ...controlHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ label: "web", cwd: "/work/web" }),
    });
    const session = (await created.json()) as {
      id: string;
      ingestUrl: string;
      streamUrl: string;
    };
    const resetUrl = `${session.streamUrl}/ui/reset`;
    const closeUrl = `${session.streamUrl}/ui/close`;
    await controlPlane.app.request(session.ingestUrl, {
      method: "POST",
      body: '{"event_id":"before-reset"}\n{"type":"event"}\n{"message":"kept private"}',
    });
    expect(
      controlPlane.sessionStore.getBuffer(session.id).read({ all: true }),
    ).toHaveLength(1);

    const preflight = await controlPlane.app.request(resetUrl, {
      method: "OPTIONS",
      headers: {
        Origin: "http://localhost:5173",
        "Access-Control-Request-Method": "POST",
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(
      "http://localhost:5173",
    );

    expect(
      (
        await controlPlane.app.request(resetUrl, {
          method: "POST",
          headers: { Origin: "http://localhost:5173" },
        })
      ).status,
    ).toBe(204);
    expect(
      controlPlane.sessionStore.getBuffer(session.id).read({ all: true }),
    ).toHaveLength(0);

    const rejected = await controlPlane.app.request(closeUrl, {
      method: "POST",
      headers: { Origin: "https://receiver.example" },
    });
    expect(rejected.status).toBe(403);

    const closed = await controlPlane.app.request(closeUrl, {
      method: "POST",
      headers: { Origin: "http://localhost:5173" },
    });
    expect(closed.status).toBe(200);
    expect(controlPlane.sessionStore.resolve(session.id).state).toBe(
      "retained",
    );
  });
});

describe("Local daemon receiver compatibility", () => {
  test.each(["gzip", "deflate", "br"] as const)(
    "decodes %s SDK envelopes",
    async (encoding) => {
      const { gzipSync, deflateSync, brotliCompressSync } =
        await import("node:zlib");
      const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
      const session = plane.sessionStore.create({
        label: "compressed",
        cwd: "/work",
      });
      const compress = {
        gzip: gzipSync,
        deflate: deflateSync,
        br: brotliCompressSync,
      }[encoding];
      const response = await plane.app.request(`/stream/${session.id}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-sentry-envelope",
          "Content-Encoding": encoding,
        },
        body: new Uint8Array(
          compress(
            '{"event_id":"compressed"}\n{"type":"event"}\n{"message":"compressed SDK"}',
          ),
        ),
      });
      expect(response.status).toBe(200);
      const events = await plane.app.request(
        `/_local/v1/sessions/${session.id}/events/compressed`,
        { headers: controlHeaders() },
      );
      expect(events.status).toBe(200);
      expect(await events.text()).toContain("compressed SDK");
    },
  );

  test("supports sendBeacon browser SDK envelopes", async () => {
    const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
    const session = plane.sessionStore.create({
      label: "browser",
      cwd: "/work",
    });
    const ingested = await plane.app.request(
      `/stream/${session.id}?sentry_client=sentry.javascript.browser/10.0`,
      {
        method: "POST",
        headers: {
          "Content-Type": "text/plain",
          Origin: "http://localhost:3000",
        },
        body: '{"event_id":"browser"}\n{"type":"event"}\n{"message":"browser SDK"}',
      },
    );
    expect(ingested.status).toBe(200);
    const response = await plane.app.request(
      `/_local/v1/sessions/${session.id}/events/browser`,
      { headers: controlHeaders() },
    );
    expect(response.status).toBe(200);
  });

  test("allows hosted viewer reads and private-network preflight while rejecting hosted mutations", async () => {
    const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
    const session = plane.sessionStore.create({
      label: "hosted",
      cwd: "/work",
    });
    const path = `/stream/${session.id}`;
    const preflight = await plane.app.request(path, {
      method: "OPTIONS",
      headers: {
        Origin: "https://local.sentry.dev",
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "Last-Event-ID",
        "Access-Control-Request-Private-Network": "true",
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://local.sentry.dev",
    );
    expect(preflight.headers.get("Access-Control-Allow-Private-Network")).toBe(
      "true",
    );
    const response = await plane.app.request(path, {
      headers: { Origin: "https://local.sentry.dev" },
    });
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://local.sentry.dev",
    );
    await response.body?.cancel();
    const mutation = await plane.app.request(path, {
      method: "POST",
      headers: { Origin: "https://local.sentry.dev" },
      body: "invalid",
    });
    expect(mutation.status).toBe(403);
  });
});

test("requires control authorization for a session named stream", async () => {
  const plane = createLocalControlPlane({ controlToken: CONTROL_TOKEN });
  const session = plane.sessionStore.create({
    label: "stream",
    cwd: "/work/stream",
  });
  const response = await plane.app.request("/_local/v1/sessions/stream");
  expect(response.status).toBe(401);
  const authorized = await plane.app.request(
    `/_local/v1/sessions/${session.id}`,
    { headers: controlHeaders() },
  );
  expect(authorized.status).toBe(200);
});
