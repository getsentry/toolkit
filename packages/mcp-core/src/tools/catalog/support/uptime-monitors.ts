import { z } from "zod";
import type { UptimeMonitor } from "../../../api-client/types";
import { formatActor } from "./api-formatting";

/** Verified against UptimeSubscription.IntervalSeconds in getsentry/sentry. */
export const UPTIME_INTERVAL_SECONDS = [
  60, 300, 600, 1200, 1800, 3600,
] as const;

/** Verified against UptimeSubscription.SupportedHTTPMethods in getsentry/sentry. */
export const UPTIME_HTTP_METHODS = [
  "GET",
  "POST",
  "HEAD",
  "PUT",
  "DELETE",
  "PATCH",
  "OPTIONS",
] as const;

export const UPTIME_MONITOR_STATUSES = ["active", "disabled"] as const;

/** How an organization frees or buys an uptime monitor seat. */
export const UPTIME_SEAT_REMEDY =
  "a billing admin raises the organization's pay-as-you-go budget in Sentry's billing settings, or another uptime monitor is disabled";

export const ParamUptimeIntervalSeconds = z
  .number()
  .int()
  .refine(
    (value): value is (typeof UPTIME_INTERVAL_SECONDS)[number] =>
      (UPTIME_INTERVAL_SECONDS as readonly number[]).includes(value),
    {
      message: `intervalSeconds must be one of: ${UPTIME_INTERVAL_SECONDS.join(", ")}`,
    },
  )
  .describe("Seconds between checks: 60, 300, 600, 1200, 1800, or 3600.");

export const ParamUptimeHttpMethod = z
  .enum(UPTIME_HTTP_METHODS)
  .describe("HTTP method used for the uptime check request.");

export const ParamUptimeMonitorStatus = z
  .enum(UPTIME_MONITOR_STATUSES)
  .describe(
    "Monitor status. `disabled` stops checks and does not count against quota.",
  );

export const ParamUptimeTimeoutMs = z
  .number()
  .int()
  .min(1000)
  .max(60_000)
  .describe("Request timeout in milliseconds.");

/**
 * Header pairs, matching HEADERS_LIST_SCHEMA in getsentry/sentry
 * (src/sentry/uptime/endpoints/validators.py).
 *
 * Not `z.tuple`: it emits `items: false` plus `prefixItems`, which VS Code
 * Copilot rejects at registration ("array type must have items").
 */
export const ParamUptimeHeaders = z
  .array(z.array(z.string()).length(2))
  .describe(
    'HTTP headers as [name, value] pairs, e.g. [["Accept","application/json"]].',
  );

export function toUptimeHeaderPairs(
  headers: string[][],
): Array<[string, string]> {
  return headers.flatMap(([name, value]) =>
    name === undefined || value === undefined ? [] : [[name, value]],
  );
}

/** Owner actor for create/update. Empty/whitespace rejected. */
export const ParamUptimeOwner = z
  .string()
  .trim()
  .min(1)
  .regex(
    /^(user|team):.+$/,
    "owner must use `user:ID` or `team:ID` format (e.g. `user:123` or `team:456`).",
  )
  .describe("Owner as `user:ID` or `team:ID`.");

const SENSITIVE_HEADER_NAMES = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "x-auth-token",
  "x-access-token",
  "x-csrf-token",
  "x-sentry-auth",
]);

export function isSensitiveHeaderName(name: string): boolean {
  // query parameters spell these with underscores: api_key, access_token
  const normalized = name.trim().toLowerCase().replaceAll("_", "-");
  if (SENSITIVE_HEADER_NAMES.has(normalized)) {
    return true;
  }
  return (
    normalized.includes("authorization") ||
    normalized.includes("api-key") ||
    normalized.includes("access-token") ||
    normalized.includes("secret") ||
    normalized.includes("password")
  );
}

export const uptimeHeaderSchema = z.object({
  name: z.string(),
  value: z.string(),
});

/**
 * Map configured headers for tool output without leaking secrets.
 * Malformed entries are skipped. Sensitive values are redacted.
 */
export function toUptimeHeadersForOutput(
  headers: unknown,
): Array<z.infer<typeof uptimeHeaderSchema>> {
  if (!Array.isArray(headers)) {
    return [];
  }

  const output: Array<z.infer<typeof uptimeHeaderSchema>> = [];
  for (const header of headers) {
    if (!Array.isArray(header) || header.length < 2) {
      continue;
    }
    const entry: unknown[] = header;
    const [name, value] = entry;
    if (typeof name !== "string" || typeof value !== "string") {
      continue;
    }
    output.push({
      name,
      value: isSensitiveHeaderName(name) ? "[REDACTED]" : value,
    });
  }
  return output;
}

export const uptimeStatusSchema = z.enum(["ok", "failed", "unknown"]);

/** Compact list item for discovery. Omits config detail agents rarely need in lists. */
export const uptimeMonitorListItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  projectSlug: z.string(),
  status: z.string(),
  uptimeStatus: uptimeStatusSchema,
  url: z.string(),
  method: z.string().optional(),
  intervalSeconds: z.number(),
  environment: z.string().optional(),
  owner: z.string().optional(),
  webUrl: z.string().url(),
});

/**
 * Mutation/detail summary: list fields plus config knobs useful after create/update.
 * Optional fields are omitted when absent instead of returned as null.
 */
export const uptimeMonitorSummarySchema = uptimeMonitorListItemSchema.extend({
  timeoutMs: z.number(),
  recoveryThreshold: z.number().optional(),
  downtimeThreshold: z.number().optional(),
  traceSampling: z.boolean().optional(),
  responseCaptureEnabled: z.boolean().optional(),
});

export type UptimeMonitorListItem = z.infer<typeof uptimeMonitorListItemSchema>;
export type UptimeMonitorSummary = z.infer<typeof uptimeMonitorSummarySchema>;

export function getUptimeOwnerName(
  monitor: Pick<UptimeMonitor, "owner">,
): string | null {
  if (!monitor.owner) {
    return null;
  }
  const formatted = formatActor(monitor.owner);
  return formatted === "unknown" ? null : formatted;
}

export function formatUptimeStatus(
  value: unknown,
): "ok" | "failed" | "unknown" {
  if (value === 1 || value === "1" || value === "ok") {
    return "ok";
  }
  if (value === 2 || value === "2" || value === "failed") {
    return "failed";
  }
  return "unknown";
}

function optionalString(value: string | null | undefined): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function toUptimeMonitorListItem(
  monitor: UptimeMonitor,
  webUrl: string,
): UptimeMonitorListItem {
  const environment = optionalString(monitor.environment);
  const owner = getUptimeOwnerName(monitor);
  return {
    id: String(monitor.id),
    name: monitor.name,
    projectSlug: monitor.projectSlug,
    status: monitor.status,
    uptimeStatus: formatUptimeStatus(monitor.uptimeStatus),
    url: monitor.url,
    ...(monitor.method ? { method: monitor.method } : {}),
    intervalSeconds: monitor.intervalSeconds,
    ...(environment ? { environment } : {}),
    ...(owner ? { owner } : {}),
    webUrl,
  };
}

export function toUptimeMonitorSummary(
  monitor: UptimeMonitor,
  webUrl: string,
): UptimeMonitorSummary {
  return {
    ...toUptimeMonitorListItem(monitor, webUrl),
    timeoutMs: monitor.timeoutMs,
    ...(monitor.recoveryThreshold !== undefined
      ? { recoveryThreshold: monitor.recoveryThreshold }
      : {}),
    ...(monitor.downtimeThreshold !== undefined
      ? { downtimeThreshold: monitor.downtimeThreshold }
      : {}),
    ...(monitor.traceSampling !== undefined
      ? { traceSampling: monitor.traceSampling }
      : {}),
    ...(monitor.responseCaptureEnabled !== undefined
      ? { responseCaptureEnabled: monitor.responseCaptureEnabled }
      : {}),
  };
}
