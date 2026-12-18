/**
 * Wire types and constants of the MCP Events extension (SEP-3415,
 * `io.modelcontextprotocol/events`, Beta).
 *
 * The SDK does not implement the extension, so the server registers its
 * methods as custom request handlers. The shapes follow the extension's
 * schema: https://github.com/modelcontextprotocol/ext-events
 */
import { z } from "zod";

export const EVENTS_EXTENSION_ID = "io.modelcontextprotocol/events";

export const EVENTS_LIST_METHOD = "events/list";
export const EVENTS_POLL_METHOD = "events/poll";
export const EVENTS_STREAM_METHOD = "events/stream";

export const EVENTS_ACTIVE_NOTIFICATION = "notifications/events/active";
export const EVENTS_EVENT_NOTIFICATION = "notifications/events/event";
export const EVENTS_HEARTBEAT_NOTIFICATION = "notifications/events/heartbeat";
export const EVENTS_ERROR_NOTIFICATION = "notifications/events/error";
export const EVENTS_TERMINATED_NOTIFICATION = "notifications/events/terminated";

/** Error codes the extension allocates. */
export const EventsErrorCode = {
  InvalidParams: -32602,
  InternalError: -32603,
  NotFound: -32023,
  Forbidden: -32024,
} as const;

export type EventDeliveryMode = "poll" | "push" | "webhook";

export type EventCursor = string | null;

/** One event type, as `events/list` describes it. */
export type EventTypeDescriptor = {
  name: string;
  title?: string;
  description: string;
  delivery: EventDeliveryMode[];
  inputSchema: Record<string, unknown>;
  payloadSchema: Record<string, unknown>;
};

/** One delivered event. */
export type EventOccurrence = {
  eventId: string;
  name: string;
  timestamp: string;
  data: Record<string, unknown>;
  cursor?: EventCursor;
};

const SubscriptionParamsShape = {
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
  cursor: z.string().nullable().optional(),
  maxAgeMs: z.number().int().nonnegative().optional(),
};

export const ListEventsParamsSchema = z
  .object({ cursor: z.string().optional() })
  .passthrough();

export const PollEventsParamsSchema = z
  .object({
    ...SubscriptionParamsShape,
    maxEvents: z.number().int().positive().optional(),
  })
  .passthrough();

export const StreamEventsParamsSchema = z
  .object({
    ...SubscriptionParamsShape,
    heartbeatMs: z.number().int().positive().optional(),
  })
  .passthrough();
