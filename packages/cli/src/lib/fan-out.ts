/**
 * Bounded fan-out over a list: run independent async work with a cap on how
 * many calls are in flight, and keep the results in input order.
 */

import pLimit from "p-limit";

/**
 * Map each item through `fn`, with at most `concurrency` calls in flight.
 * Results keep the order of `items`, and the first rejection rejects the
 * whole map, as with `Promise.all`.
 *
 * Use it for independent work over a list whose length the code does not
 * fix, instead of an `await` in a loop or an unbounded `Promise.all`. Pass
 * the cap the work needs, such as `ORG_FANOUT_CONCURRENCY` for API calls.
 */
export async function mapBounded<T, R>(
  items: Iterable<T>,
  fn: (item: T, index: number) => PromiseLike<R> | R,
  concurrency: number,
): Promise<R[]> {
  return await pLimit(concurrency).map(items, fn);
}
