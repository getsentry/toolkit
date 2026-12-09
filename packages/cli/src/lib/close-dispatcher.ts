/**
 * Node's global `fetch` (undici) keeps a pool of keep-alive sockets open after
 * a command finishes its work. Those sockets keep the event loop referenced,
 * so the process lingers instead of exiting on its own (see #1237).
 *
 * Destroying the global dispatcher releases the pooled sockets, letting the
 * loop drain naturally.
 *
 * `destroy()` aborts in-flight requests and returns immediately rather than
 * waiting for them to settle, so it can't hang the exit path. The call runs in
 * a `finally` after the command has already produced its result, so it must
 * never reject — a shutdown error here would otherwise mask the command's
 * outcome.
 */
import { logger } from "./logger.js";

const GLOBAL_DISPATCHER = Symbol.for("undici.globalDispatcher.1");
const log = logger.withTag("close-dispatcher");

export async function closeGlobalDispatcher(): Promise<void> {
  const dispatcher = (globalThis as Record<PropertyKey, unknown>)[
    GLOBAL_DISPATCHER
  ];

  if (
    typeof dispatcher !== "object" ||
    dispatcher === null ||
    !("destroy" in dispatcher) ||
    typeof dispatcher.destroy !== "function"
  ) {
    return;
  }

  try {
    await (dispatcher.destroy as (this: object) => Promise<void> | void).call(
      dispatcher,
    );
  } catch (error) {
    // Socket teardown errors are irrelevant once we're on the way out.
    log.debug("Failed to close global HTTP dispatcher during shutdown", {
      error,
    });
  }
}
