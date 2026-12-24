/** Reads values of SDK payloads, which can have any shape. */

import { parseEventTimestamp } from "./timestamp.js";

const TRACE_ID_RE = /^[0-9a-f]{32}$/i;

export function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function text(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

export function traceId(value: unknown): string | undefined {
  return typeof value === "string" && TRACE_ID_RE.test(value)
    ? value.toLowerCase()
    : undefined;
}

/**
 * Convert an SDK timestamp to ISO 8601 with the parser the tail and viewer
 * use: epoch seconds, numeric strings, and ISO strings, with a time that has
 * no timezone read as UTC.
 */
export function isoTimestamp(value: unknown): string | undefined {
  const seconds = parseEventTimestamp(value);
  if (seconds === undefined) {
    return;
  }
  const date = new Date(seconds * 1000);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}
