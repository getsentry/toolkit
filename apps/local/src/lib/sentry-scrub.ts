import type { Breadcrumb, ErrorEvent } from "@sentry/react";

/**
 * Breadcrumb categories that can carry the user's captured telemetry or local
 * receiver URLs: console output, network calls, and clicked element text.
 */
const DROPPED_BREADCRUMB_CATEGORIES = new Set([
  "console",
  "fetch",
  "xhr",
  "ui.click",
  "ui.input",
]);

/**
 * Drop the query string and hash from a URL. The viewer keeps the receiver
 * URL and selected session in the query (`?url=http://localhost:8969/stream`).
 */
function stripUrlQuery(url: string): string {
  const end = url.search(/[?#]/);
  return end === -1 ? url : url.slice(0, end);
}

/** Keep only route changes, without their query strings. */
export function scrubBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb | null {
  if (
    breadcrumb.category &&
    DROPPED_BREADCRUMB_CATEGORIES.has(breadcrumb.category)
  ) {
    return null;
  }
  if (breadcrumb.category === "navigation" && breadcrumb.data) {
    const { from, to } = breadcrumb.data;
    return {
      ...breadcrumb,
      data: {
        ...breadcrumb.data,
        ...(typeof from === "string" ? { from: stripUrlQuery(from) } : {}),
        ...(typeof to === "string" ? { to: stripUrlQuery(to) } : {}),
      },
    };
  }
  return breadcrumb;
}

/** Remove the receiver URL from the page URL and the Referer header. */
export function scrubEvent(event: ErrorEvent): ErrorEvent {
  if (event.request) {
    if (event.request.url) {
      event.request.url = stripUrlQuery(event.request.url);
    }
    delete event.request.query_string;
    if (event.request.headers) {
      delete event.request.headers["Referer"];
    }
  }
  return event;
}
