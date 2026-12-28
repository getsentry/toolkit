import { spawnSync } from "node:child_process";
import { createReceiverEnvelope } from "../../../src/commands/local/receiver-ingest.js";
import { describe, expect, test, vi } from "vitest";
import {
  createLocalSessionStore,
  LEASE_GRACE_MS,
} from "../../../src/commands/local/session-store.js";

describe("LocalSessionStore", () => {
  test("grows retention without losing envelopes, IDs or live subscribers", async () => {
    const store = createLocalSessionStore();
    const session = store.create({
      label: "web",
      cwd: "/web",
      maxEnvelopes: 2,
    });
    const buffer = store.getBuffer(session.id);
    const messages: string[] = [];
    const reader = buffer.subscribe((container) =>
      messages.push(container.getData().toString()),
    );
    function ingest(id: string) {
      buffer.put(
        createReceiverEnvelope({
          contentType: "application/x-sentry-envelope",
          body: Buffer.from(
            `{"event_id":"${id}"}\n{"type":"event"}\n{"message":"${id}"}`,
          ),
        }),
      );
      buffer.stream(reader);
    }
    ingest("one");
    ingest("two");
    const retained = buffer.read({ all: true });
    expect(store.resolve(session.id).maxEnvelopes).toBe(2);
    await store.setMaxEnvelopes(session.id, 4);
    expect(store.getBuffer(session.id)).toBe(buffer);
    expect(buffer.read({ all: true })).toEqual(retained);
    ingest("three");
    ingest("four");
    expect(buffer.read({ all: true })).toHaveLength(4);
    expect(messages).toHaveLength(4);
    await expect(store.setMaxEnvelopes(session.id, 3)).rejects.toThrow(
      /retained envelopes/,
    );
    expect(buffer.read({ all: true })).toHaveLength(4);
    buffer.clear();
    await store.setMaxEnvelopes(session.id, 1);
    ingest("five");
    ingest("six");
    expect(buffer.read({ all: true })).toHaveLength(1);
    expect(messages).toHaveLength(6);
    buffer.unsubscribe(reader);
  });

  test("keeps original arrival times when resizing", async () => {
    const store = createLocalSessionStore();
    const session = store.create({
      label: "timed",
      cwd: "/timed",
      maxEnvelopes: 2,
    });
    const buffer = store.getBuffer(session.id);
    const time = vi.spyOn(Date, "now").mockReturnValue(1000);
    try {
      buffer.put(
        createReceiverEnvelope({
          contentType: "application/x-sentry-envelope",
          body: Buffer.from('{"event_id":"old"}\n{"type":"event"}\n{}'),
        }),
      );
      time.mockReturnValue(61001);
      await store.setMaxEnvelopes(session.id, 4);
      expect(buffer.read({ timeWindow: 60 })).toHaveLength(0);
      expect(buffer.read({ all: true })).toHaveLength(1);
    } finally {
      time.mockRestore();
    }
  });

  test("creates isolated sessions with stable IDs and readable labels", () => {
    const store = createLocalSessionStore({ now: () => 1000 });

    const web = store.create({ label: "web", cwd: "/work/web" });
    const api = store.create({ label: "api", cwd: "/work/api" });

    expect(web.id).not.toBe(api.id);
    expect(web.label).toBe("web");
    expect(store.resolve(web.id)).toMatchObject({ id: web.id, label: "web" });
    expect(store.resolve("api")).toMatchObject({
      id: api.id,
      cwd: "/work/api",
    });
  });

  test("resolves a reused label to its open session, else the newest one", () => {
    let now = 1000;
    const store = createLocalSessionStore({ now: () => now });
    const first = store.create({ label: "web", cwd: "/work/one" });
    now = 2000;
    const second = store.create({ label: "web", cwd: "/work/two" });
    store.close(second.id);

    expect(store.resolve("web").id).toBe(first.id);
    expect(store.choose("web").others).toEqual([]);
    store.close(first.id);
    expect(store.resolve("web").id).toBe(second.id);
    expect(() => store.resolve("api")).toThrow(/not found/);
  });

  test("picks the newest open session for a shared label and names the others", () => {
    let now = 1000;
    const store = createLocalSessionStore({ now: () => now });
    const older = store.create({ label: "web", cwd: "/work/one" });
    now = 2000;
    const newer = store.create({ label: "web", cwd: "/work/two" });
    now = 3000;
    store.recordActivity(older.id);

    const choice = store.choose("web");
    expect(choice.session.id).toBe(newer.id);
    expect(choice.others.map(({ id }) => id)).toEqual([older.id]);
    expect(store.choose(older.id)).toMatchObject({
      session: { id: older.id },
      others: [],
    });
  });

  test("lets runs share the open session with their name until the last one leaves", () => {
    let now = 1000;
    const store = createLocalSessionStore({ now: () => now });
    const first = store.acquire({ label: "web", cwd: "/work/web" });
    now = 2000;
    const second = store.acquire({ label: "web", cwd: "/work/web" });

    expect(first.reused).toBe(false);
    expect(second).toMatchObject({
      reused: true,
      session: { id: first.session.id },
    });
    expect(store.list()).toHaveLength(1);
    expect(store.release(first.session.id, first.leaseId).state).toBe("open");
    expect(store.release(first.session.id, second.leaseId).state).toBe(
      "retained",
    );

    // A closed session takes no new runs.
    const next = store.acquire({ label: "web", cwd: "/work/web" });
    expect(next.reused).toBe(false);
    expect(next.session.id).not.toBe(first.session.id);
    expect(store.choose("web").others).toEqual([]);
  });

  test("leaves a session made with create open when the runs that joined it end", () => {
    const store = createLocalSessionStore();
    const session = store.create({ label: "web", cwd: "/work/web" });
    const joined = store.acquire({ label: "web", cwd: "/work/web" });

    expect(joined).toMatchObject({ reused: true, session: { id: session.id } });
    expect(store.release(session.id, joined.leaseId).state).toBe("open");
  });

  test("releases a lease once, so a repeated release cannot end another run's hold", () => {
    const store = createLocalSessionStore();
    const first = store.acquire({ label: "web", cwd: "/work/web" });
    const second = store.acquire({ label: "web", cwd: "/work/web" });

    // The stream connection and the run both give back the first lease.
    store.release(first.session.id, first.leaseId);
    expect(store.release(first.session.id, first.leaseId).state).toBe("open");
    expect(store.release(first.session.id, second.leaseId).state).toBe(
      "retained",
    );
  });

  test("drops a lease whose run never opened its stream, so the next run starts fresh", () => {
    let now = 1000;
    const store = createLocalSessionStore({ now: () => now });
    const killed = store.acquire({ label: "web", cwd: "/work/web" });
    const attached = store.acquire({ label: "other", cwd: "/work/other" });
    expect(store.attachLease(attached.session.id, attached.leaseId)).toBe(true);

    now += LEASE_GRACE_MS;
    const next = store.acquire({ label: "web", cwd: "/work/web" });

    expect(store.resolve(killed.session.id).state).toBe("retained");
    expect(next.reused).toBe(false);
    // A run whose stream is open keeps its lease however long it runs.
    expect(store.resolve(attached.session.id).state).toBe("open");
  });

  test("keeps a lease whose run reconnects its stream within the grace", () => {
    let now = 1000;
    const store = createLocalSessionStore({ now: () => now });
    const run = store.acquire({ label: "web", cwd: "/work/web" });
    const killed = store.acquire({ label: "api", cwd: "/work/api" });
    store.attachLease(run.session.id, run.leaseId);
    store.attachLease(killed.session.id, killed.leaseId);

    // Both streams drop; only the run that is still alive reconnects.
    store.detachLease(run.session.id, run.leaseId);
    store.detachLease(killed.session.id, killed.leaseId);
    now += LEASE_GRACE_MS - 1;
    store.attachLease(run.session.id, run.leaseId);
    now += LEASE_GRACE_MS;
    store.pruneExpired();

    expect(store.resolve(run.session.id).state).toBe("open");
    expect(store.resolve(killed.session.id).state).toBe("retained");
  });

  test("lists the apps that a killed run left until they end or the session closes", () => {
    let now = 1000;
    const store = createLocalSessionStore({ now: () => now });
    const gone = spawnSync(process.execPath, ["--version"]).pid;
    const killedRun = (label: string, pid: number) => {
      const { session, leaseId } = store.acquire({ label, cwd: "/work" });
      store.setProcesses(session.id, leaseId, [
        {
          name: "app",
          command: "node app.js",
          state: "running",
          restarts: 0,
          pid,
          runPid: gone,
        },
      ]);
    };
    killedRun("left", process.pid);
    killedRun("ended", gone);
    now += LEASE_GRACE_MS;
    store.pruneExpired();

    expect(store.resolve("ended").state).toBe("retained");
    expect(store.resolve("left").state).toBe("open");
    expect(store.listProcesses("left")).toMatchObject([{ pid: process.pid }]);
    store.close("left");
    expect(store.listProcesses("left")).toEqual([]);
  });

  test("removes a run's session that closes without telemetry when asked to", () => {
    const store = createLocalSessionStore();
    const empty = store.acquire({ label: "empty", cwd: "/work" });
    const kept = store.acquire({ label: "kept", cwd: "/work" });
    const closedByStream = store.acquire({ label: "stream", cwd: "/work" });
    store.getBuffer(kept.session.id).put(
      createReceiverEnvelope({
        body: Buffer.from('{}\n{"type":"event"}\n{}'),
        contentType: "application/x-sentry-envelope",
      }),
    );

    store.release(empty.session.id, empty.leaseId);
    expect(store.discardIfEmpty(empty.session.id)).toBe(true);
    expect(() => store.resolve(empty.session.id)).toThrow(/not found/);
    expect(store.release(kept.session.id, kept.leaseId).state).toBe("retained");
    expect(store.discardIfEmpty(kept.session.id)).toBe(false);

    // The lease already ended, which closed the session; the run's own
    // release still lets it be removed.
    const { id } = closedByStream.session;
    store.release(id, closedByStream.leaseId);
    store.release(id, closedByStream.leaseId);
    expect(store.discardIfEmpty(id)).toBe(true);

    // A session still held by another run is never removed.
    const shared = store.acquire({ label: "shared", cwd: "/work" });
    store.acquire({ label: "shared", cwd: "/work" });
    store.release(shared.session.id, shared.leaseId);
    expect(store.discardIfEmpty(shared.session.id)).toBe(false);
  });

  test("reuses a session when an agent retries with the same client ID", () => {
    const store = createLocalSessionStore();
    const first = store.create({
      clientId: "agent-turn-7",
      label: "web",
      cwd: "/work/web",
    });
    const retried = store.create({
      clientId: "agent-turn-7",
      label: "web",
      cwd: "/work/web",
    });

    expect(retried.id).toBe(first.id);
    expect(store.list()).toHaveLength(1);
  });

  test("retains a closed session for three hours and then expires it", () => {
    let now = 1000;
    const store = createLocalSessionStore({ now: () => now });
    const session = store.create({ label: "web", cwd: "/work/web" });

    store.close(session.id);
    now += 3 * 60 * 60 * 1000 - 1;
    expect(store.pruneExpired()).toEqual([]);
    expect(store.resolve(session.id).state).toBe("retained");

    now += 1;
    expect(store.pruneExpired()).toEqual([session.id]);
    expect(() => store.resolve(session.id)).toThrow(/not found/i);
  });

  test("reports the sessions after each create, close, and expiry, not on activity or reset", () => {
    let now = 1000;
    const onChange = vi.fn();
    const store = createLocalSessionStore({ now: () => now, onChange });
    const session = store.create({ label: "web", cwd: "/work/web" });
    expect(onChange).toHaveBeenLastCalledWith([
      expect.objectContaining({ id: session.id, state: "open" }),
    ]);
    store.create({ clientId: "retry", label: "api", cwd: "/work/api" });
    store.create({ clientId: "retry", label: "api", cwd: "/work/api" });
    expect(onChange).toHaveBeenCalledTimes(2);

    store.recordActivity(session.id);
    store.reset(session.id);
    expect(onChange).toHaveBeenCalledTimes(2);

    store.close(session.id);
    store.close(session.id);
    expect(onChange).toHaveBeenCalledTimes(3);
    expect(onChange.mock.lastCall?.[0]).toContainEqual(
      expect.objectContaining({ id: session.id, state: "retained" }),
    );

    expect(store.pruneExpired()).toEqual([]);
    expect(onChange).toHaveBeenCalledTimes(3);
    now += 3 * 60 * 60 * 1000;
    expect(store.pruneExpired()).toEqual([session.id]);
    expect(onChange).toHaveBeenCalledTimes(4);
    expect(onChange.mock.lastCall?.[0]).toEqual([
      expect.objectContaining({ label: "api" }),
    ]);
  });

  test("does not extend the expiry of a closed session after activity", () => {
    let now = 1000;
    const store = createLocalSessionStore({ now: () => now });
    const session = store.create({ label: "web", cwd: "/work/web" });
    store.close(session.id);

    now += 2 * 60 * 60 * 1000;
    store.recordActivity(session.id);
    now += 2 * 60 * 60 * 1000;

    expect(store.pruneExpired()).toEqual([session.id]);
    expect(() => store.resolve(session.id)).toThrow(/not found/i);
  });

  test("lifecycle notifications carry the frozen deadline through close and reset", () => {
    let now = 1000;
    const store = createLocalSessionStore({ now: () => now });
    const session = store.create({ label: "web", cwd: "/work/web" });
    const listener = vi.fn();
    const unsubscribe = store.subscribe(session.id, listener);
    store.reset(session.id);
    expect(listener).toHaveBeenLastCalledWith({
      state: "open",
      action: "reset",
    });
    const closed = store.close(session.id);
    expect(listener).toHaveBeenLastCalledWith({
      state: "retained",
      expiresAt: closed.expiresAt,
    });
    now += 60_000;
    expect(store.close(session.id).expiresAt).toBe(closed.expiresAt);
    store.reset(session.id);
    expect(listener).toHaveBeenLastCalledWith({
      state: "retained",
      action: "reset",
      expiresAt: closed.expiresAt,
    });
    expect(store.resolve(session.id).expiresAt).toBe(closed.expiresAt);
    unsubscribe();
  });
});
