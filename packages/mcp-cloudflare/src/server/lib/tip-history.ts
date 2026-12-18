import { logWarn } from "@sentry/mcp-core/telem/logging";
import type { TipHistory } from "@sentry/mcp-core/types";

/** Side quest history in KV: one key per user and quest, expiring after its period. */
export function createKvTipHistory({
  kv,
  userId,
  waitUntil,
}: {
  kv: KVNamespace;
  userId: string;
  waitUntil: (promise: Promise<unknown>) => void;
}): TipHistory {
  const toKvKey = (key: string) => `tip:${userId}:${key}`;
  return {
    async seen(keys) {
      const values = await kv.get(keys.map(toKvKey));
      return new Set(
        keys.filter((key) => typeof values.get(toKvKey(key)) === "string"),
      );
    },
    async record(key, everySeconds) {
      waitUntil(
        kv
          .put(toKvKey(key), "1", { expirationTtl: everySeconds })
          .catch((error: unknown) => {
            // KV allows one write a second per key, and a parallel call already wrote this one.
            if (String(error).includes("429")) {
              return;
            }
            logWarn("Failed to write side quest history", {
              loggerScope: ["cloudflare", "tip-history"],
              extra: { key, error: String(error) },
            });
          }),
      );
    },
  };
}
