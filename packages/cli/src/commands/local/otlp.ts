/**
 * OTLP/HTTP ingest for Local receivers and sessions: `POST <url>/v1/traces`
 * and `<url>/v1/logs`, with protobuf or JSON bodies, as Relay serves them
 * (`relay-server/src/endpoints/integrations/otlp.rs`).
 *
 * Each request becomes one Sentry envelope, of a span v2 item and a log
 * item, that goes through the same admission as SDK envelopes: retention,
 * the close and reset rules, and the filter for Local's own requests. The
 * receivers import this module on their first OTLP request, so the CLI's
 * other commands never load it.
 */

import type { Context } from "hono";
import { otelToSentryLog, otelToSentrySpan } from "./otlp-convert.js";
import { normalizeLog, normalizeSpan } from "./otlp-normalize.js";
import {
  decodeLogsJson,
  decodeLogsProtobuf,
  decodeTracesJson,
  decodeTracesProtobuf,
  OtlpDecodeError,
} from "./otlp-wire.js";
import {
  contentEncoding,
  decompressBody,
  ingestReceiverEnvelope,
  MAX_DECODED_BYTES,
  type ReceiverBuffer,
  reportIngestStatus,
} from "./receiver-ingest.js";

/** The OTLP signals Local takes. */
export type OtlpSignal = "traces" | "logs";

/** How the request was encoded; the response uses the same. */
type OtlpFormat = "protobuf" | "json";

/**
 * How Local answers an OTLP request. 200 has an empty export response; any
 * other status a `google.rpc.Status` with `message`.
 */
export type OtlpOutcome = {
  format: OtlpFormat;
  status: 200 | 400 | 410 | 413 | 415 | 503;
  message?: string;
};

const PROTOBUF = "application/x-protobuf";
const JSON_TYPE = "application/json";
const SENTRY_ENVELOPE = "application/x-sentry-envelope";

/** `google.rpc.Code` for each status, as Relay maps them. */
const GRPC_CODES: Record<OtlpOutcome["status"], number> = {
  200: 0,
  400: 3, // INVALID_ARGUMENT
  410: 2, // UNKNOWN
  413: 8, // RESOURCE_EXHAUSTED
  415: 3, // INVALID_ARGUMENT
  503: 14, // UNAVAILABLE
};

const MESSAGES: Record<Exclude<OtlpOutcome["status"], 200>, string> = {
  400: "invalid request",
  410: "Session is closed; create a new session to capture events.",
  413: "request too large",
  415: "unsupported content type",
  503: "receiver is busy; retry later",
};

/** The request's format from its media type, without parameters. */
function formatOf(contentType: string | undefined): OtlpFormat | undefined {
  const mediaType = contentType?.split(";")[0]?.trim().toLowerCase();
  if (mediaType === PROTOBUF) return "protobuf";
  if (mediaType === JSON_TYPE) return "json";
  return;
}

/** Serialize one envelope item with an explicit length. */
function envelopeItem(
  type: string,
  contentType: string,
  items: unknown[],
): string {
  const payload = JSON.stringify({ items });
  return `${JSON.stringify({
    type,
    // Lets span records prefer an SDK's copy of the same span.
    otlp: true,
    item_count: items.length,
    content_type: contentType,
    length: Buffer.byteLength(payload),
  })}\n${payload}`;
}

/**
 * Convert a decoded body into an envelope with a span or log item, or
 * undefined when the request held nothing.
 */
function toEnvelope(
  signal: OtlpSignal,
  format: OtlpFormat,
  body: Buffer,
): Buffer | undefined {
  let item: string | undefined;
  if (signal === "traces") {
    const traces =
      format === "protobuf"
        ? decodeTracesProtobuf(body)
        : decodeTracesJson(body);
    const spans = traces.resourceSpans.flatMap(({ resource, scopeSpans }) =>
      scopeSpans.flatMap(({ scope, spans: otlpSpans }) =>
        otlpSpans.flatMap((otlpSpan) => {
          const span = otelToSentrySpan(otlpSpan, resource, scope);
          if (!span) return [];
          normalizeSpan(span);
          return [span];
        }),
      ),
    );
    if (spans.length) {
      item = envelopeItem(
        "span",
        "application/vnd.sentry.items.span.v2+json",
        spans,
      );
    }
  } else {
    const logs =
      format === "protobuf" ? decodeLogsProtobuf(body) : decodeLogsJson(body);
    const entries = logs.resourceLogs.flatMap(({ resource, scopeLogs }) =>
      scopeLogs.flatMap(({ scope, logRecords }) =>
        logRecords.map((record) => {
          const log = otelToSentryLog(record, resource, scope);
          normalizeLog(log);
          return log;
        }),
      ),
    );
    if (entries.length) {
      item = envelopeItem(
        "log",
        "application/vnd.sentry.items.log+json",
        entries,
      );
    }
  }
  return item === undefined ? undefined : Buffer.from(`{}\n${item}\n`);
}

/**
 * Take one OTLP request into `buffer`. `body` is the raw request body, or
 * the status {@link readReceiverBody} gave up with. Tells the buffer's
 * listeners when the request was too large, as SDK envelopes do.
 */
export async function ingestOtlp(
  buffer: ReceiverBuffer,
  signal: OtlpSignal,
  input: {
    body: Buffer | 400 | 413;
    contentType: string | undefined;
    encoding: string | undefined;
    /** URL the request was posted to, which identifies Local's own routes. */
    receiverUrl: string;
    userAgent: string | undefined;
    /** Name of the run's process whose URL took the request. */
    process?: string | undefined;
    /** The app whose URL took the request; see `envelopeSender`. */
    sender?: string | undefined;
    /** Capture had stopped by the time the body arrived. */
    closed?: boolean;
  },
): Promise<OtlpOutcome> {
  const outcome = await admit(buffer, signal, input);
  if (outcome.status === 413) reportIngestStatus(buffer, 413);
  return outcome;
}

async function admit(
  buffer: ReceiverBuffer,
  signal: OtlpSignal,
  input: Parameters<typeof ingestOtlp>[2],
): Promise<OtlpOutcome> {
  const format = formatOf(input.contentType);
  // Relay answers an unknown media type in JSON.
  if (!format) return { format: "json", status: 415 };
  if (typeof input.body === "number") return { format, status: input.body };
  const encoding = contentEncoding(input.encoding);
  if (encoding === 415) {
    return { format, status: 415, message: "unsupported content encoding" };
  }
  const body = await decompressBody(input.body, encoding);
  if (body === 400) {
    return {
      format,
      status: 400,
      message: "The body could not be decompressed.",
    };
  }
  if (body === 413 || body.length > MAX_DECODED_BYTES)
    return { format, status: 413 };
  if (input.closed) return { format, status: 410 };
  let envelope: Buffer | undefined;
  try {
    envelope = toEnvelope(signal, format, body);
  } catch (error) {
    if (!(error instanceof OtlpDecodeError)) throw error;
    return {
      format,
      status: 400,
      message: `invalid ${format === "protobuf" ? "protobuf" : "JSON"} ${signal}: ${error.message}`,
    };
  }
  if (!envelope) return { format, status: 200 };
  const result = await ingestReceiverEnvelope(buffer, {
    body: envelope,
    contentType: SENTRY_ENVELOPE,
    receiverUrl: input.receiverUrl,
    userAgent: input.userAgent,
    process: input.process,
    sender: input.sender,
  });
  return {
    format,
    status: typeof result === "number" ? result : result.status,
  };
}

/** Encode a `google.rpc.Status`: field 1 `code`, field 2 `message`. */
function encodeStatus(code: number, message: string): Uint8Array<ArrayBuffer> {
  const text = Buffer.from(message);
  const varint = (value: number) => {
    const bytes: number[] = [];
    let rest = value;
    while (rest >= 0x80) {
      bytes.push((rest % 0x80) + 0x80);
      rest = Math.floor(rest / 0x80);
    }
    bytes.push(rest);
    return bytes;
  };
  return Uint8Array.from([
    0x08,
    ...varint(code),
    0x12,
    ...varint(text.length),
    ...text,
  ]);
}

/** The response to an OTLP request, in the format of its body. */
export function otlpResponse(c: Context, outcome: OtlpOutcome): Response {
  const { format, status } = outcome;
  if (status === 503) c.header("Retry-After", "1");
  if (status === 200) {
    // An empty `Export*ServiceResponse`.
    return format === "json"
      ? c.json({})
      : c.body(new Uint8Array(0), 200, { "Content-Type": PROTOBUF });
  }
  const code = GRPC_CODES[status];
  const message = outcome.message ?? MESSAGES[status];
  return format === "json"
    ? c.json({ code, message }, status)
    : c.body(encodeStatus(code, message), status, { "Content-Type": PROTOBUF });
}
