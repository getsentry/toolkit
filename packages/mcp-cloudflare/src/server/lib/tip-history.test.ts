import { describe, expect, it, vi } from "vitest";
import { createKvTipHistory } from "./tip-history";

function createKv(stored: Record<string, string> = {}) {
  return {
    get: vi.fn(
      async (keys: string[]) =>
        new Map(keys.map((key) => [key, stored[key] ?? null])),
    ),
    put: vi.fn(async () => {}),
  };
}

function create(kv: ReturnType<typeof createKv>) {
  const waitUntil = vi.fn();
  const history = createKvTipHistory({
    kv: kv as unknown as KVNamespace,
    userId: "42",
    waitUntil,
  });
  return { history, waitUntil };
}

describe("createKvTipHistory", () => {
  it("reads the user's keys in one request", async () => {
    const kv = createKv({ "tip:42:a": "1", "tip:7:b": "1" });
    const { history } = create(kv);

    expect(await history.seen(["a", "b"])).toEqual(new Set(["a"]));
    expect(kv.get).toHaveBeenCalledOnce();
    expect(kv.get).toHaveBeenCalledWith(["tip:42:a", "tip:42:b"]);
  });

  it("writes a key that expires after the period, without waiting for it", async () => {
    const kv = createKv();
    const { history, waitUntil } = create(kv);

    await history.record("a", 86_400);

    expect(kv.put).toHaveBeenCalledWith("tip:42:a", "1", {
      expirationTtl: 86_400,
    });
    expect(waitUntil).toHaveBeenCalledOnce();
  });

  it("raises a period under KV's minimum TTL", async () => {
    const kv = createKv();
    const { history } = create(kv);

    await history.record("a", 10);

    expect(kv.put).toHaveBeenCalledWith("tip:42:a", "1", {
      expirationTtl: 60,
    });
  });
});
