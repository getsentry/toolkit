/**
 * Browser origins that `--allowed-origin` (`-A`) lets reach a foreground
 * receiver, in addition to loopback origins and the hosted viewer.
 *
 * Entries follow Spotlight's `-A`: a full origin such as
 * `https://myapp.local:3000` matches only that origin, and a bare hostname
 * such as `myapp.local` matches it on any scheme and port. There are no
 * wildcards, so `myapp.local` does not match `api.myapp.local`.
 */

import { textParser } from "../../lib/completion-target.js";
import { ValidationError } from "../../lib/errors.js";
import { logger } from "../../lib/logger.js";

const FLAG = "allowed-origin";

/** Characters that make a bare hostname carry a port, path, or userinfo. */
const NOT_A_HOSTNAME_RE = /[:/?#@\\]/;

/** Origins from `--allowed-origin`, normalized for matching. */
type AllowedOrigins = {
  /** Full origins (`scheme://host[:port]`), matched exactly. */
  readonly origins: ReadonlySet<string>;
  /** Bare hostnames, matched on any scheme and port. */
  readonly hostnames: ReadonlySet<string>;
};

function isHttpUrl(url: URL): boolean {
  return url.protocol === "http:" || url.protocol === "https:";
}

/**
 * Parse one `--allowed-origin` entry into the form a browser sends in
 * `Origin`: a full origin as `scheme://host[:port]` (default port dropped),
 * or a bare hostname in lowercase (IDNs in punycode).
 */
export function parseAllowedOrigin(value: string): string {
  const entry = value.trim();
  if (entry.includes("*")) {
    throw new ValidationError(
      `Invalid allowed origin "${value}". Wildcards are not supported; list each origin or hostname.`,
      FLAG,
    );
  }
  if (entry.includes("://")) {
    const url = URL.canParse(entry) ? new URL(entry) : undefined;
    if (
      !url ||
      !isHttpUrl(url) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash ||
      entry.endsWith("?") ||
      entry.endsWith("#")
    ) {
      throw new ValidationError(
        `Invalid allowed origin "${value}". Use an http or https origin such as https://myapp.local:3000, with no path.`,
        FLAG,
      );
    }
    return url.origin;
  }
  const url =
    entry && URL.canParse(`http://${entry}`)
      ? new URL(`http://${entry}`)
      : undefined;
  // IPv6 hosts are bracketed and contain colons; only they may.
  const bare = entry.startsWith("[")
    ? entry.replace(/^\[[^\]]*\]$/, "")
    : entry;
  if (!url || NOT_A_HOSTNAME_RE.test(bare)) {
    throw new ValidationError(
      `Invalid allowed origin "${value}". Use a hostname such as myapp.local or an origin such as https://myapp.local:3000.`,
      FLAG,
    );
  }
  return url.hostname;
}

/** Group parsed `--allowed-origin` entries; undefined when there are none. */
export function createAllowedOrigins(
  entries: readonly string[] | undefined,
): AllowedOrigins | undefined {
  if (!entries?.length) return;
  const origins = new Set<string>();
  const hostnames = new Set<string>();
  for (const entry of entries) {
    (entry.includes("://") ? origins : hostnames).add(entry);
  }
  return { origins, hostnames };
}

/** Whether a request's `Origin` header is one the user allowed. */
export function isAllowedOrigin(
  allowed: AllowedOrigins | undefined,
  origin: string | undefined,
): boolean {
  if (!allowed || !origin || !URL.canParse(origin)) return false;
  const url = new URL(origin);
  // Browsers send the serialized origin; anything else is not one.
  if (!isHttpUrl(url) || url.origin !== origin) return false;
  return allowed.origins.has(origin) || allowed.hostnames.has(url.hostname);
}

/**
 * Refuse `--allowed-origin` with `--session`. The daemon is shared by every
 * session, so it keeps the default browser origins.
 */
export function validateAllowedOriginsScope(
  entries: readonly string[] | undefined,
  session: string | undefined,
): void {
  if (entries?.length && session !== undefined) {
    throw new ValidationError(
      "--allowed-origin cannot be used with --session. Daemon sessions accept browser pages only from loopback origins and the hosted viewer.",
      FLAG,
    );
  }
}

/** Say that `--allowed-origin` does not change a receiver this command attached to. */
export function warnAllowedOriginsIgnored(
  entries: readonly string[] | undefined,
  url: string,
): void {
  if (entries?.length) {
    logger.warn(
      `--allowed-origin applies only to a receiver this command starts. The server at ${url} keeps its own allowed origins.`,
    );
  }
}

/** `-A`/`--allowed-origin` on `local serve` and `local run`. */
export const ALLOWED_ORIGIN_FLAG = {
  kind: "parsed",
  parse: textParser(parseAllowedOrigin),
  brief:
    "Also let browser pages from this origin or hostname reach the receiver (repeatable)",
  variadic: ",",
  optional: true,
} as const;
