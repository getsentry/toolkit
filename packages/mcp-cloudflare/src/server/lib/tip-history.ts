import { logWarn } from "@sentry/mcp-core/telem/logging";
import type { TipHistory } from "@sentry/mcp-core/types";

// KV rejects an expirationTtl under 60 seconds.
const MIN_TTL_SECONDS = 60;

/** Side quest history in KV: one key per user and quest, expiring after the quest's period. */
export function createKvTipHistory({
  kv,
  userId,
  waitUntil,
}: {
  kv: KVNamespace;
  userId: string;
  waitUntil: (promise: Promise<unknown>) => void;
}): TipHistory {
  const key = (id: string) => `tip:${userId}:${id}`;
  return {
    async seen(ids) {
      const values = await kv.get(ids.map(key));
      return new Set(ids.filter((id) => values.get(key(id)) !== null));
    },
    async record(id, everySeconds) {
      waitUntil(
        kv
          .put(key(id), "1", {
            expirationTtl: Math.max(everySeconds, MIN_TTL_SECONDS),
          })
          .catch((error: unknown) => {
            logWarn("Failed to write side quest history", {
              loggerScope: ["cloudflare", "tip-history"],
              extra: { id, error: String(error) },
            });
          }),
      );
    },
  };
}
