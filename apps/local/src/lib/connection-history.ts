import {
  getStreamUrlFromHash,
  getStreamUrlFromQuery,
  parseStreamEndpoint,
} from "./spotlight.ts";

export const CONNECTION_HISTORY_KEY = "sentry.local.recent-connections";
const MAX_CONNECTIONS = 5;

/** Re-pair daemon receivers through discovery, without retaining session capabilities. */
export function receiverAddress(stream: string): string {
  const endpoint = parseStreamEndpoint(stream);
  return endpoint?.kind === "loopback"
    ? new URL("/stream", endpoint.url).toString()
    : stream;
}

/** Display endpoints without query credentials. */
export function connectionLabel(stream: string): string {
  const url = new URL(stream);
  return `${url.origin}${url.pathname}`;
}

export function rememberConnection(
  history: string[],
  stream: string,
): string[] {
  if (!parseStreamEndpoint(stream)) return history;
  const url = receiverAddress(stream);
  const label = connectionLabel(url);
  return [
    url,
    ...history.filter((entry) => connectionLabel(entry) !== label),
  ].slice(0, MAX_CONNECTIONS);
}

/** Query-bearing remote connections stay in this tab's session storage only. */
export function readConnectionHistory(): string[] {
  try {
    const value: unknown = JSON.parse(
      window.sessionStorage.getItem(CONNECTION_HISTORY_KEY) ?? "[]",
    );
    if (!Array.isArray(value)) return [];
    return value
      .slice(0, MAX_CONNECTIONS)
      .reduceRight<string[]>(
        (history, entry: unknown) =>
          typeof entry === "string"
            ? rememberConnection(history, entry)
            : history,
        [],
      );
  } catch {
    return [];
  }
}

export function saveConnectionHistory(history: string[]): void {
  try {
    window.sessionStorage.setItem(
      CONNECTION_HISTORY_KEY,
      JSON.stringify(history.slice(0, MAX_CONNECTIONS)),
    );
  } catch {
    // The current tab's in-memory history still works when storage is unavailable.
  }
}

/**
 * Only a receiver link in the page URL connects on load. A plain visit shows
 * the landing with the last receiver filled in, so a stale saved address does
 * not fail before the user asks to connect.
 */
export function hasStartupConnectionLink(): boolean {
  return Boolean(
    getStreamUrlFromHash(window.location.hash) ??
    getStreamUrlFromQuery(window.location.search),
  );
}
