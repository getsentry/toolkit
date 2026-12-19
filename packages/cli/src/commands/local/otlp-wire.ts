/**
 * Decode OTLP/HTTP request bodies, protobuf or JSON, into the messages that
 * `script/generate-otlp-proto.ts` generates from `opentelemetry-proto`.
 *
 * `@bufbuild/protobuf` reads both encodings. 64-bit integers decode as
 * `bigint`, and unknown fields are ignored, as OTLP requires of receivers.
 * The OTLP JSON mapping is proto3 JSON with one difference that
 * {@link otlpJsonToProto3} rewrites before parsing: trace and span IDs are
 * hex, not base64. The rest it shares with proto3 JSON: lowerCamelCase keys,
 * integer enums, and 64-bit integers as strings or numbers.
 */

import {
  type DescMessage,
  fromBinary,
  fromJson,
  type JsonValue,
  type MessageShape,
  ScalarType,
} from "@bufbuild/protobuf";
import {
  type ExportLogsServiceRequest,
  ExportLogsServiceRequestSchema,
} from "../../generated/otlp/opentelemetry/proto/collector/logs/v1/logs_service_pb.js";
import {
  type ExportTraceServiceRequest,
  ExportTraceServiceRequestSchema,
} from "../../generated/otlp/opentelemetry/proto/collector/trace/v1/trace_service_pb.js";

/** A request body that is not a valid OTLP message. */
export class OtlpDecodeError extends Error {}

/** The `bytes` fields that the OTLP JSON mapping writes as hex. */
const HEX_ID_FIELDS = new Set(["trace_id", "span_id", "parent_span_id"]);

const HEX_RE = /^(?:[0-9a-fA-F]{2})*$/;

/**
 * Rewrite OTLP JSON for `message` into proto3 JSON: the hex trace and span
 * IDs of any message become base64. Everything else passes through for
 * `fromJson` to check.
 */
function otlpJsonToProto3(message: DescMessage, json: unknown): unknown {
  if (json === null || typeof json !== "object" || Array.isArray(json)) {
    return json;
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(json)) {
    const field = message.fields.find(
      ({ jsonName, name }) => jsonName === key || name === key,
    );
    if (field?.message) {
      const nested = field.message;
      out[key] = Array.isArray(value)
        ? value.map((item) => otlpJsonToProto3(nested, item))
        : otlpJsonToProto3(nested, value);
    } else if (
      field?.fieldKind === "scalar" &&
      field.scalar === ScalarType.BYTES &&
      HEX_ID_FIELDS.has(field.name) &&
      typeof value === "string"
    ) {
      if (!HEX_RE.test(value)) {
        throw new OtlpDecodeError(`${field.jsonName} is not hex`);
      }
      out[key] = Buffer.from(value, "hex").toString("base64");
    } else {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Read OTLP JSON, already parsed, as `schema`. Tests read Relay's JSON
 * fixtures of single spans, log records, and resources with it.
 */
export function fromOtlpJson<Desc extends DescMessage>(
  schema: Desc,
  json: unknown,
): MessageShape<Desc> {
  const proto3 = otlpJsonToProto3(schema, json);
  try {
    return fromJson(schema, proto3 as JsonValue, { ignoreUnknownFields: true });
  } catch (error) {
    throw new OtlpDecodeError(
      error instanceof Error ? error.message : String(error),
    );
  }
}

function decodeBinary<Desc extends DescMessage>(
  schema: Desc,
  body: Uint8Array,
): MessageShape<Desc> {
  try {
    return fromBinary(schema, body, { readUnknownFields: false });
  } catch (error) {
    // Truncated or malformed input, or nesting deep enough to exhaust the stack.
    throw new OtlpDecodeError(
      error instanceof Error ? error.message : String(error),
    );
  }
}

function decodeJson<Desc extends DescMessage>(
  schema: Desc,
  body: Uint8Array,
): MessageShape<Desc> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(body));
  } catch {
    throw new OtlpDecodeError("body is not JSON");
  }
  return fromOtlpJson(schema, parsed);
}

/** Decode a protobuf `ExportTraceServiceRequest`. */
export function decodeTracesProtobuf(
  body: Uint8Array,
): ExportTraceServiceRequest {
  return decodeBinary(ExportTraceServiceRequestSchema, body);
}

/** Decode a protobuf `ExportLogsServiceRequest`. */
export function decodeLogsProtobuf(body: Uint8Array): ExportLogsServiceRequest {
  return decodeBinary(ExportLogsServiceRequestSchema, body);
}

/** Decode an OTLP JSON `ExportTraceServiceRequest`. */
export function decodeTracesJson(body: Uint8Array): ExportTraceServiceRequest {
  return decodeJson(ExportTraceServiceRequestSchema, body);
}

/** Decode an OTLP JSON `ExportLogsServiceRequest`. */
export function decodeLogsJson(body: Uint8Array): ExportLogsServiceRequest {
  return decodeJson(ExportLogsServiceRequestSchema, body);
}
