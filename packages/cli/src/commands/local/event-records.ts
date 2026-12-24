/**
 * Error, message, and transaction events of a Local session, for the Sentry
 * API routes the daemon serves (`sentry-api.ts`): error search and event
 * details.
 */

import type { GetProjectEventResponse } from "@sentry/api";
import { summarizeEvent } from "../../lib/formatters/local.js";
import { decodeUuidV7Timestamp } from "../../lib/hex-id.js";
import { omitUndefined } from "../../lib/omit-undefined.js";
import type { ParsedReceiverEnvelope } from "./envelope.js";
import { eventIdFrom } from "./event-lookup.js";
import { record, text, traceId } from "./payload-values.js";
import {
  exceptionMessage,
  exceptionValues,
  exceptionValueText,
} from "./exception-values.js";
import { hostedEvent, messageText, tagPairs } from "./hosted-event.js";
import type { LocalAttributeValue } from "./span-records.js";
import { parseEventTimestamp } from "./timestamp.js";

/** One event a session holds. */
export type LocalEventRecord = {
  /** 32 lowercase hex digits. */
  readonly id: string;
  /** Sentry's event type: `default` is a message without an exception. */
  readonly type: "error" | "default" | "transaction";
  readonly title: string;
  readonly message: string | undefined;
  readonly level: string;
  readonly errorType: string | undefined;
  readonly errorValue: string | undefined;
  /** Seconds since the epoch: `timestamp`, or when it arrived. */
  readonly time: number;
  /** Seconds since the epoch. */
  readonly arrived: number;
  readonly traceId: string | undefined;
  readonly spanId: string | undefined;
  readonly transaction: string | undefined;
  readonly platform: string | undefined;
  readonly sdkName: string | undefined;
  /** Name of the run's process that sent it. */
  readonly process: string | undefined;
  /** Tags, with the event fields Sentry also stores as tags. */
  readonly attributes: Readonly<Record<string, LocalAttributeValue>>;
  readonly payload: Record<string, unknown>;
};

/** An event ID as Sentry writes it: SDKs may send dashes or upper case. */
function canonicalId(id: string): string {
  return id.replaceAll("-", "").toLowerCase();
}

/** Every event in `envelopes`, in arrival order. */
export function collectEventRecords(
  envelopes: readonly ParsedReceiverEnvelope[],
): LocalEventRecord[] {
  return envelopes.flatMap(({ envelope: [header, items], process }) => {
    const envelopeId = header.__spotlight_envelope_id;
    const arrived =
      (decodeUuidV7Timestamp(envelopeId)?.createdAt.getTime() ?? 0) / 1000;
    return items
      .filter(([{ type }]) => type === "event" || type === "transaction")
      .map(([itemHeader, payload]): LocalEventRecord => {
        const isTransaction = itemHeader.type === "transaction";
        const transaction = text(payload["transaction"]);
        const summary = summarizeEvent(payload);
        const exception = record(exceptionValues(payload["exception"]).at(-1));
        const errorType = text(exception["type"]);
        const errorValue = exceptionValueText(exception["value"]);
        const trace = record(record(payload["contexts"])["trace"]);
        const level = isTransaction ? "info" : summary.level;
        const title =
          summary.kind === "error"
            ? `${summary.errorType}: ${summary.text}`
            : // Its first line, as in Sentry
              (summary.text.trim().split("\n", 1)[0] ?? "");
        return {
          id: canonicalId(
            eventIdFrom(payload) ??
              eventIdFrom(itemHeader) ??
              eventIdFrom(header) ??
              envelopeId,
          ),
          type: isTransaction
            ? "transaction"
            : summary.kind === "message"
              ? "default"
              : "error",
          title: isTransaction ? (transaction ?? "") : title,
          message: messageText(payload),
          level,
          errorType,
          errorValue: errorValue && exceptionMessage(errorType, errorValue),
          time: parseEventTimestamp(payload["timestamp"]) ?? arrived,
          arrived,
          traceId: traceId(trace["trace_id"]),
          spanId: text(trace["span_id"]),
          transaction,
          platform: text(payload["platform"]),
          sdkName: text(record(payload["sdk"])["name"]),
          process,
          attributes: {
            ...omitUndefined({
              environment: text(payload["environment"]),
              release: text(payload["release"]),
              dist: text(payload["dist"]),
              server_name: text(payload["server_name"]),
            }),
            ...Object.fromEntries(
              tagPairs(payload["tags"]).map(({ key, value }) => [key, value]),
            ),
          },
          payload,
        };
      });
  });
}

/**
 * An event as Sentry returns it. What only Sentry's processing adds stays
 * empty.
 *
 * @param groupId - ID of its issue; a transaction has none
 */
export function toProjectEvent(
  event: LocalEventRecord,
  groupId?: string,
): GetProjectEventResponse {
  const { payload } = event;
  const hosted = hostedEvent(
    payload,
    {
      eventId: event.id,
      receivedAt: new Date(event.arrived * 1000).toISOString(),
    },
    event.message,
  );
  const tags = { level: event.level, ...event.attributes };
  return {
    ...hosted,
    id: event.id,
    eventID: event.id,
    // A session ID is not numeric, as a project ID must be.
    projectID: "0",
    groupID: groupId ?? null,
    type: event.type,
    title: event.title,
    message: event.message ?? "",
    location: null,
    culprit: event.transaction ?? null,
    platform: event.platform ?? null,
    dateCreated: new Date(event.time * 1000).toISOString(),
    dateReceived: hosted.dateReceived ?? null,
    size: null,
    dist: text(payload["dist"]) ?? null,
    entries: hosted.entries ?? [],
    metadata: omitUndefined({
      title: event.title,
      type: event.errorType,
      value: event.errorValue,
    }),
    tags: Object.entries(tags).map(([key, value]) => ({
      key,
      value: String(value),
    })),
    contexts: Object.fromEntries(
      Object.entries(hosted.contexts ?? {}).map(([name, context]) => [
        name,
        { type: name, ...record(context) },
      ]),
    ),
    context: record(payload["extra"]),
    packages: {},
    sdk: {
      name: hosted.sdk?.name ?? null,
      version: hosted.sdk?.version ?? null,
    },
    user: hosted.user ?? null,
    occurrence: null,
    errors: [],
    userReport: null,
    sdkUpdates: [],
    resolvedWith: [],
    nextEventID: null,
    previousEventID: null,
    _meta: {},
    // The hosted client type narrows `release` and `contexts` beyond what a
    // session can know.
  } as unknown as GetProjectEventResponse;
}
