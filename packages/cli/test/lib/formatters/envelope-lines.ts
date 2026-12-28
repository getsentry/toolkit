/** Formats whole envelopes, as a tail does item by item. */

import {
  createReplayTracker,
  type FilterValue,
  formatItem,
  formatItemJson,
  isItemIncluded,
} from "../../../src/lib/formatters/local.js";

type Container = {
  getParsedEnvelope: () => { envelope: readonly [unknown, unknown[]] } | null;
};

function includedItems(
  container: Container,
  filters: ReadonlySet<FilterValue>,
) {
  const [header, items] = container.getParsedEnvelope()?.envelope ?? [{}, []];
  return (items as [unknown, unknown][])
    .map(([itemHeader, payload]) => ({
      header: header as Record<string, unknown>,
      itemHeader: itemHeader as { type?: string },
      payload: payload as Record<string, unknown>,
    }))
    .filter(({ itemHeader, payload }) =>
      isItemIncluded(itemHeader.type, filters, payload),
    );
}

export function formatEnvelopeLines(
  container: Container,
  filters: ReadonlySet<FilterValue> = new Set(),
  replays = createReplayTracker(),
): string[] {
  return includedItems(container, filters).flatMap(
    ({ header, itemHeader, payload }) =>
      formatItem(
        itemHeader.type,
        payload,
        header,
        itemHeader.type ?? "envelope",
        { showAttributes: false, replays },
      ),
  );
}

export function formatEnvelopeLinesJson(container: Container): string[] {
  return includedItems(container, new Set()).flatMap(
    ({ header, itemHeader, payload }) =>
      formatItemJson(itemHeader.type, payload, header, false, itemHeader),
  );
}
