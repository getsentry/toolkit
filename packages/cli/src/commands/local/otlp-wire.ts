/**
 * Decode OTLP/HTTP request bodies, protobuf or JSON, with the decoders that
 * `script/generate-otlp-proto.ts` generates from `opentelemetry-proto`.
 *
 * Protobuf decodes on `@bufbuild/protobuf/wire`'s `BinaryReader`; unknown
 * fields are skipped, as OTLP requires of receivers, and 64-bit integers are
 * `bigint`. JSON goes through the generated `fromJSON`, which reads proto3
 * JSON: lowerCamelCase or original field names, enums as integers or names,
 * and 64-bit integers as strings or numbers. The OTLP JSON mapping differs
 * from it in one way that {@link hexIdsToBase64} rewrites first: trace and
 * span IDs are hex, not base64.
 */

import { ExportLogsServiceRequest } from "../../generated/otlp/opentelemetry/proto/collector/logs/v1/logs_service.js";
import { ExportTraceServiceRequest } from "../../generated/otlp/opentelemetry/proto/collector/trace/v1/trace_service.js";

/** A request body that is not a valid OTLP message. */
export class OtlpDecodeError extends Error {}

/** The keys of the `bytes` fields that the OTLP JSON mapping writes as hex. */
const HEX_ID_KEYS = new Set([
  "traceId",
  "trace_id",
  "spanId",
  "span_id",
  "parentSpanId",
  "parent_span_id",
]);

const HEX_RE = /^(?:[0-9a-fA-F]{2})*$/;

/**
 * Rewrite the hex trace and span IDs in OTLP JSON to base64, as proto3 JSON
 * writes `bytes`. No other OTLP trace or logs field uses these names.
 */
function hexIdsToBase64(json: unknown): unknown {
  if (Array.isArray(json)) return json.map(hexIdsToBase64);
  if (json === null || typeof json !== "object") return json;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(json)) {
    if (HEX_ID_KEYS.has(key) && typeof value === "string") {
      if (!HEX_RE.test(value)) throw new OtlpDecodeError(`${key} is not hex`);
      out[key] = Buffer.from(value, "hex").toString("base64");
    } else {
      out[key] = hexIdsToBase64(value);
    }
  }
  return out;
}

function decodeError(error: unknown): OtlpDecodeError {
  return error instanceof OtlpDecodeError
    ? error
    : new OtlpDecodeError(
        error instanceof Error ? error.message : String(error),
      );
}

/**
 * Read OTLP JSON, already parsed, as `message`. Tests read Relay's JSON
 * fixtures of single spans, log records, and resources with it.
 */
export function fromOtlpJson<T>(
  message: { fromJSON(object: unknown): T },
  json: unknown,
): T {
  if (json === null || typeof json !== "object" || Array.isArray(json)) {
    throw new OtlpDecodeError("not a JSON object");
  }
  try {
    return message.fromJSON(hexIdsToBase64(json));
  } catch (error) {
    // Values of the wrong type, such as an int64 that is not an integer.
    throw decodeError(error);
  }
}

function decodeBinary<T>(
  message: { decode(input: Uint8Array): T },
  body: Uint8Array,
): T {
  try {
    return message.decode(body);
  } catch (error) {
    // Truncated or malformed input, or nesting past the decoder's limit.
    throw decodeError(error);
  }
}

function decodeJson<T>(
  message: { fromJSON(object: unknown): T },
  body: Uint8Array,
): T {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(body));
  } catch {
    throw new OtlpDecodeError("body is not JSON");
  }
  return fromOtlpJson(message, parsed);
}

/** Decode a protobuf `ExportTraceServiceRequest`. */
export function decodeTracesProtobuf(
  body: Uint8Array,
): ExportTraceServiceRequest {
  return decodeBinary(ExportTraceServiceRequest, body);
}

/** Decode a protobuf `ExportLogsServiceRequest`. */
export function decodeLogsProtobuf(body: Uint8Array): ExportLogsServiceRequest {
  return decodeBinary(ExportLogsServiceRequest, body);
}

/** Decode an OTLP JSON `ExportTraceServiceRequest`. */
export function decodeTracesJson(body: Uint8Array): ExportTraceServiceRequest {
  return decodeJson(ExportTraceServiceRequest, body);
}

/** Decode an OTLP JSON `ExportLogsServiceRequest`. */
export function decodeLogsJson(body: Uint8Array): ExportLogsServiceRequest {
  return decodeJson(ExportLogsServiceRequest, body);
}
