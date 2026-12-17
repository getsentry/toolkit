import {
  getStreamUrlFromHash,
  getStreamUrlFromQuery,
  parseStreamEndpoint,
} from "./spotlight.ts";

/** The daemon address for a loopback stream, so Connect re-pairs through discovery. */
export function receiverAddress(stream: string): string {
  const endpoint = parseStreamEndpoint(stream);
  return endpoint?.kind === "loopback"
    ? new URL("/stream", endpoint.url).toString()
    : stream;
}

/**
 * Only a receiver link in the page URL connects on load. A plain visit shows
 * the landing with the default receiver filled in and waits for Connect.
 */
export function hasStartupConnectionLink(): boolean {
  return Boolean(
    getStreamUrlFromHash(window.location.hash) ??
    getStreamUrlFromQuery(window.location.search),
  );
}

export const RECENT_RECEIVERS_STORAGE_KEY = "sentry.local.recent-receivers";
const MAX_RECENT_RECEIVERS = 5;

/**
 * Put a receiver first in the recent list and keep at most five. A daemon
 * session is stored as its daemon's `/stream`, because session IDs change
 * every run. Remote URLs with a query string are skipped: the query may hold
 * a token, and this list lives in localStorage.
 */
export function rememberReceiver(recent: string[], stream: string): string[] {
  if (!parseStreamEndpoint(stream)) return recent;
  const address = receiverAddress(stream);
  if (new URL(address).search) return recent;
  return [address, ...recent.filter((entry) => entry !== address)].slice(
    0,
    MAX_RECENT_RECEIVERS,
  );
}

/** Read the recent receivers, dropping anything that is not a valid receiver. */
export function readRecentReceivers(): string[] {
  try {
    const value: unknown = JSON.parse(
      window.localStorage.getItem(RECENT_RECEIVERS_STORAGE_KEY) ?? "[]",
    );
    if (!Array.isArray(value)) return [];
    return value
      .slice(0, MAX_RECENT_RECEIVERS)
      .reduceRight<string[]>(
        (recent, entry: unknown) =>
          typeof entry === "string" ? rememberReceiver(recent, entry) : recent,
        [],
      );
  } catch {
    return [];
  }
}

export function saveRecentReceivers(recent: string[]): void {
  try {
    window.localStorage.setItem(
      RECENT_RECEIVERS_STORAGE_KEY,
      JSON.stringify(recent.slice(0, MAX_RECENT_RECEIVERS)),
    );
  } catch {
    // Private browsing or browser policy can disable storage; the tab still works.
  }
}
