import type { TipHistory } from "../internal/side-quests";

/** A tip history in memory, with a clock the test controls. */
export function createMemoryTipHistory() {
  const expiries = new Map<string, number>();
  let now = 0;
  const history: TipHistory = {
    async seen(ids) {
      return new Set(ids.filter((id) => (expiries.get(id) ?? 0) > now));
    },
    async record(id, everySeconds) {
      expiries.set(id, now + everySeconds * 1000);
    },
  };
  return {
    history,
    advance(ms: number) {
      now += ms;
    },
  };
}
