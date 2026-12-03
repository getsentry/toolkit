import {
  getStreamUrlFromHash,
  getStreamUrlFromQuery,
  parseStreamEndpoint,
} from "./spotlight.ts";

/** Re-pair daemon receivers through discovery, without retaining session capabilities. */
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
