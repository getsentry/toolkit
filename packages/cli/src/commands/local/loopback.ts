/** Browser-safe hostname normalization and shared Local loopback policy. */
export function normalizeLocalHostname(host: string): string {
  return host.replace(/^\[|\]$/g, "").toLowerCase();
}

/** Hostnames of Local's supported loopback interfaces. */
export const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "::1"];

/** Whether a hostname identifies one of Local's supported loopback interfaces. */
export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.includes(normalizeLocalHostname(host));
}

/** Match loopback origins on any port (http or https), including IPv6. */
export const LOOPBACK_ORIGIN_RE =
  /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/**
 * Whether a request is addressed to loopback: its URL's hostname, and its
 * `Host` header when present, name a loopback interface. Same-origin browser
 * GETs may omit `Origin`, and the Node adapter derives ordinary URLs from
 * `Host` but accepts absolute targets too, so both are checked.
 */
export function isLoopbackAddressed(
  url: string,
  authority: string | undefined,
): boolean {
  return (
    isLoopbackHost(new URL(url).hostname) &&
    (authority === undefined ||
      LOOPBACK_ORIGIN_RE.test(`http://${authority.toLowerCase()}`))
  );
}
