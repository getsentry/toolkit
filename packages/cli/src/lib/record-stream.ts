/**
 * Turns the records a command's callbacks produce into the yields of its
 * generator, so `--json` output goes through the shared output path: a
 * local tail's records, and `sentry wizard --json`'s.
 */

import { CommandOutput } from "./formatters/output.js";

/** Records pushed by callbacks, yielded by the command's generator. */
export type RecordStream<T> = {
  /** Queue a record for the next yield. */
  readonly push: (record: T) => void;
  /**
   * Yield queued records until `done` settles, then the ones left, and
   * return or throw what `done` did.
   */
  readonly until: <R>(
    done: Promise<R>,
  ) => AsyncGenerator<CommandOutput<T>, R, unknown>;
};

/** Create an empty {@link RecordStream}. */
export function createRecordStream<T>(): RecordStream<T> {
  const pending: T[] = [];
  let wake: (() => void) | undefined;

  const push = (record: T): void => {
    pending.push(record);
    wake?.();
  };

  async function* until<R>(
    done: Promise<R>,
  ): AsyncGenerator<CommandOutput<T>, R, unknown> {
    const state = { settled: false };
    const outcome = done.finally(() => {
      state.settled = true;
      wake?.();
    });
    // Awaited after the last record; not an unhandled rejection meanwhile.
    outcome.catch(() => undefined);
    while (pending.length > 0 || !state.settled) {
      const record = pending.shift();
      if (record !== undefined) {
        yield new CommandOutput(record);
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- waits for the next record
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
      wake = undefined;
    }
    return await outcome;
  }

  return { push, until };
}
