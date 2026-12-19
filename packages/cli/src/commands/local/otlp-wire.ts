/**
 * Decode OTLP/HTTP request bodies, protobuf or JSON, into one in-memory
 * shape for `otlp-convert.ts`.
 *
 * Only the messages of `ExportTraceServiceRequest` and
 * `ExportLogsServiceRequest` are read, from `opentelemetry-proto`'s
 * `trace/v1`, `logs/v1`, `common/v1`, and `resource/v1`. Their field numbers
 * are stable, so a small wire reader decodes them without a protobuf library.
 * Unknown fields are skipped, as protobuf readers do. The JSON reader follows
 * the OTLP JSON mapping, as Relay's `opentelemetry-proto` serde does: camelCase
 * keys, hex trace and span IDs, base64 `bytesValue`, integer enums, and 64-bit
 * integers as strings or numbers.
 */

/** An OTLP `AnyValue`. Unset values and `stringValueStrindex` decode as undefined. */
export type OtlpValue =
  | { type: "string"; value: string }
  | { type: "bool"; value: boolean }
  | { type: "int"; value: bigint }
  | { type: "double"; value: number }
  | { type: "bytes"; value: Uint8Array }
  | { type: "array"; value: (OtlpValue | undefined)[] }
  | { type: "kvlist"; value: OtlpKeyValue[] };

/** An OTLP `KeyValue`. */
export type OtlpKeyValue = { key: string; value: OtlpValue | undefined };

/** An OTLP `Resource`. */
export type OtlpResource = { attributes: OtlpKeyValue[] };

/** An OTLP `InstrumentationScope`. */
export type OtlpScope = {
  name: string;
  version: string;
  attributes: OtlpKeyValue[];
};

/** An OTLP `Status`. */
export type OtlpStatus = { message: string; code: number };

/** An OTLP `Span.Link`. */
export type OtlpLink = {
  traceId: Uint8Array;
  spanId: Uint8Array;
  attributes: OtlpKeyValue[];
  flags: number;
};

/** An OTLP `Span`. Timestamps are unsigned nanoseconds since the epoch. */
export type OtlpSpan = {
  traceId: Uint8Array;
  spanId: Uint8Array;
  traceState: string;
  parentSpanId: Uint8Array;
  flags: number;
  name: string;
  kind: number;
  startTimeUnixNano: bigint;
  endTimeUnixNano: bigint;
  attributes: OtlpKeyValue[];
  links: OtlpLink[];
  status: OtlpStatus | undefined;
};

/** An OTLP `LogRecord`. Timestamps are unsigned nanoseconds since the epoch. */
export type OtlpLogRecord = {
  timeUnixNano: bigint;
  observedTimeUnixNano: bigint;
  severityNumber: number;
  severityText: string;
  body: OtlpValue | undefined;
  attributes: OtlpKeyValue[];
  traceId: Uint8Array;
  spanId: Uint8Array;
  eventName: string;
};

/** Spans, grouped by the resource and scope that sent them. */
export type OtlpTraces = {
  resourceSpans: {
    resource: OtlpResource | undefined;
    scopeSpans: { scope: OtlpScope | undefined; spans: OtlpSpan[] }[];
  }[];
};

/** Log records, grouped by the resource and scope that sent them. */
export type OtlpLogs = {
  resourceLogs: {
    resource: OtlpResource | undefined;
    scopeLogs: { scope: OtlpScope | undefined; logRecords: OtlpLogRecord[] }[];
  }[];
};

/** The body is not the message its content type says. */
export class OtlpDecodeError extends Error {}

/** `AnyValue` nesting beyond this depth is rejected rather than recursed into. */
const MAX_DEPTH = 64;

const EMPTY = new Uint8Array(0);
const utf8 = new TextDecoder("utf-8", { fatal: true });

const WIRE_VARINT = 0;
const WIRE_FIXED64 = 1;
const WIRE_BYTES = 2;
const WIRE_FIXED32 = 5;

/** A cursor over one protobuf message. */
class Reader {
  readonly bytes: Uint8Array;
  private readonly view: DataView;
  pos: number;
  readonly end: number;

  constructor(bytes: Uint8Array, start = 0, end = bytes.length) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.pos = start;
    this.end = end;
  }

  varint(): bigint {
    let result = 0n;
    for (let shift = 0n; shift < 70n; shift += 7n) {
      if (this.pos >= this.end) throw new OtlpDecodeError("truncated varint");
      const byte = this.bytes[this.pos++] ?? 0;
      // The 7-bit groups don't overlap, so adding them is OR-ing them.
      result += BigInt(byte % 0x80) * 2n ** shift;
      if (byte < 0x80) return BigInt.asUintN(64, result);
    }
    throw new OtlpDecodeError("varint too long");
  }

  /** A varint as a signed 32-bit integer, as protobuf reads `int32` and enums. */
  int32(): number {
    return Number(BigInt.asIntN(32, this.varint()));
  }

  /** A varint for tags and lengths, which must fit a safe integer. */
  uint(): number {
    const value = this.varint();
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new OtlpDecodeError("length out of range");
    }
    return Number(value);
  }

  private take(size: number): number {
    const at = this.pos;
    if (size > this.end - at) throw new OtlpDecodeError("truncated field");
    this.pos += size;
    return at;
  }

  fixed64(): bigint {
    return this.view.getBigUint64(this.take(8), true);
  }

  fixed32(): number {
    return this.view.getUint32(this.take(4), true);
  }

  double(): number {
    return this.view.getFloat64(this.take(8), true);
  }

  /** A length-delimited field: its start and end in {@link bytes}. */
  delimited(): [number, number] {
    const length = this.uint();
    const start = this.take(length);
    return [start, start + length];
  }

  bytesField(): Uint8Array {
    const [start, end] = this.delimited();
    return this.bytes.slice(start, end);
  }

  string(): string {
    const [start, end] = this.delimited();
    try {
      return utf8.decode(this.bytes.subarray(start, end));
    } catch {
      throw new OtlpDecodeError("string field is not UTF-8");
    }
  }

  message<T>(read: (reader: Reader) => T): T {
    const [start, end] = this.delimited();
    return read(new Reader(this.bytes, start, end));
  }

  skip(wireType: number): void {
    if (wireType === WIRE_VARINT) this.varint();
    else if (wireType === WIRE_FIXED64) this.take(8);
    else if (wireType === WIRE_BYTES) this.delimited();
    else if (wireType === WIRE_FIXED32) this.take(4);
    else throw new OtlpDecodeError(`unsupported wire type ${wireType}`);
  }
}

/**
 * Read every field of the message under `reader`, handing each known field
 * to `fields[<field number>]`. A known field with another wire type than
 * its declared one is an error, as in other protobuf readers.
 */
function readFields(
  reader: Reader,
  fields: Record<number, [wireType: number, read: () => void]>,
): void {
  while (reader.pos < reader.end) {
    const tag = reader.uint();
    const fieldNumber = Math.floor(tag / 8);
    const wireType = tag % 8;
    const field = fields[fieldNumber];
    if (!field) {
      reader.skip(wireType);
      continue;
    }
    if (field[0] !== wireType) {
      throw new OtlpDecodeError(
        `field ${fieldNumber} has wire type ${wireType}`,
      );
    }
    field[1]();
  }
}

function readAnyValue(reader: Reader, depth: number): OtlpValue | undefined {
  if (depth > MAX_DEPTH) throw new OtlpDecodeError("value nested too deep");
  let value: OtlpValue | undefined;
  readFields(reader, {
    1: [WIRE_BYTES, () => (value = { type: "string", value: reader.string() })],
    2: [
      WIRE_VARINT,
      () => (value = { type: "bool", value: reader.varint() !== 0n }),
    ],
    3: [
      WIRE_VARINT,
      () =>
        (value = { type: "int", value: BigInt.asIntN(64, reader.varint()) }),
    ],
    4: [
      WIRE_FIXED64,
      () => (value = { type: "double", value: reader.double() }),
    ],
    5: [
      WIRE_BYTES,
      () => {
        const values: (OtlpValue | undefined)[] = [];
        reader.message((array) =>
          readFields(array, {
            1: [
              WIRE_BYTES,
              () =>
                values.push(
                  array.message((item) => readAnyValue(item, depth + 1)),
                ),
            ],
          }),
        );
        value = { type: "array", value: values };
      },
    ],
    6: [
      WIRE_BYTES,
      () => {
        const values: OtlpKeyValue[] = [];
        reader.message((list) =>
          readFields(list, {
            1: [
              WIRE_BYTES,
              () =>
                values.push(list.message((kv) => readKeyValue(kv, depth + 1))),
            ],
          }),
        );
        value = { type: "kvlist", value: values };
      },
    ],
    7: [
      WIRE_BYTES,
      () => (value = { type: "bytes", value: reader.bytesField() }),
    ],
    // 8: string_value_strindex, which only profiles use; Relay drops it too.
    8: [
      WIRE_VARINT,
      () => {
        reader.varint();
        value = undefined;
      },
    ],
  });
  return value;
}

function readKeyValue(reader: Reader, depth = 0): OtlpKeyValue {
  const keyValue: OtlpKeyValue = { key: "", value: undefined };
  readFields(reader, {
    1: [WIRE_BYTES, () => (keyValue.key = reader.string())],
    2: [
      WIRE_BYTES,
      () =>
        (keyValue.value = reader.message((value) =>
          readAnyValue(value, depth),
        )),
    ],
  });
  return keyValue;
}

/** Push each `KeyValue` of a repeated attributes field onto `into`. */
function attributeField(
  reader: Reader,
  into: OtlpKeyValue[],
): [number, () => void] {
  return [
    WIRE_BYTES,
    () => into.push(reader.message((kv) => readKeyValue(kv))),
  ];
}

function readResource(reader: Reader): OtlpResource {
  const resource: OtlpResource = { attributes: [] };
  readFields(reader, { 1: attributeField(reader, resource.attributes) });
  return resource;
}

function readScope(reader: Reader): OtlpScope {
  const scope: OtlpScope = { name: "", version: "", attributes: [] };
  readFields(reader, {
    1: [WIRE_BYTES, () => (scope.name = reader.string())],
    2: [WIRE_BYTES, () => (scope.version = reader.string())],
    3: attributeField(reader, scope.attributes),
  });
  return scope;
}

function readLink(reader: Reader): OtlpLink {
  const link: OtlpLink = {
    traceId: EMPTY,
    spanId: EMPTY,
    attributes: [],
    flags: 0,
  };
  readFields(reader, {
    1: [WIRE_BYTES, () => (link.traceId = reader.bytesField())],
    2: [WIRE_BYTES, () => (link.spanId = reader.bytesField())],
    4: attributeField(reader, link.attributes),
    6: [WIRE_FIXED32, () => (link.flags = reader.fixed32())],
  });
  return link;
}

function readStatus(reader: Reader): OtlpStatus {
  const status: OtlpStatus = { message: "", code: 0 };
  readFields(reader, {
    2: [WIRE_BYTES, () => (status.message = reader.string())],
    3: [WIRE_VARINT, () => (status.code = reader.int32())],
  });
  return status;
}

function emptySpan(): OtlpSpan {
  return {
    traceId: EMPTY,
    spanId: EMPTY,
    traceState: "",
    parentSpanId: EMPTY,
    flags: 0,
    name: "",
    kind: 0,
    startTimeUnixNano: 0n,
    endTimeUnixNano: 0n,
    attributes: [],
    links: [],
    status: undefined,
  };
}

function readSpan(reader: Reader): OtlpSpan {
  const span = emptySpan();
  readFields(reader, {
    1: [WIRE_BYTES, () => (span.traceId = reader.bytesField())],
    2: [WIRE_BYTES, () => (span.spanId = reader.bytesField())],
    3: [WIRE_BYTES, () => (span.traceState = reader.string())],
    4: [WIRE_BYTES, () => (span.parentSpanId = reader.bytesField())],
    5: [WIRE_BYTES, () => (span.name = reader.string())],
    6: [WIRE_VARINT, () => (span.kind = reader.int32())],
    7: [WIRE_FIXED64, () => (span.startTimeUnixNano = reader.fixed64())],
    8: [WIRE_FIXED64, () => (span.endTimeUnixNano = reader.fixed64())],
    9: attributeField(reader, span.attributes),
    13: [WIRE_BYTES, () => span.links.push(reader.message(readLink))],
    15: [WIRE_BYTES, () => (span.status = reader.message(readStatus))],
    16: [WIRE_FIXED32, () => (span.flags = reader.fixed32())],
  });
  return span;
}

function emptyLogRecord(): OtlpLogRecord {
  return {
    timeUnixNano: 0n,
    observedTimeUnixNano: 0n,
    severityNumber: 0,
    severityText: "",
    body: undefined,
    attributes: [],
    traceId: EMPTY,
    spanId: EMPTY,
    eventName: "",
  };
}

function readLogRecord(reader: Reader): OtlpLogRecord {
  const log = emptyLogRecord();
  readFields(reader, {
    1: [WIRE_FIXED64, () => (log.timeUnixNano = reader.fixed64())],
    2: [WIRE_VARINT, () => (log.severityNumber = reader.int32())],
    3: [WIRE_BYTES, () => (log.severityText = reader.string())],
    5: [
      WIRE_BYTES,
      () => (log.body = reader.message((value) => readAnyValue(value, 0))),
    ],
    6: attributeField(reader, log.attributes),
    9: [WIRE_BYTES, () => (log.traceId = reader.bytesField())],
    10: [WIRE_BYTES, () => (log.spanId = reader.bytesField())],
    11: [WIRE_FIXED64, () => (log.observedTimeUnixNano = reader.fixed64())],
    12: [WIRE_BYTES, () => (log.eventName = reader.string())],
  });
  return log;
}

/**
 * Read a resource-grouped list (`ResourceSpans` or `ResourceLogs`): field 1
 * is the resource, field 2 each scope group, whose field 1 is the scope and
 * field 2 each record.
 */
function readGroups<T>(
  body: Uint8Array,
  readRecord: (reader: Reader) => T,
): {
  resource: OtlpResource | undefined;
  scopes: { scope: OtlpScope | undefined; records: T[] }[];
}[] {
  const reader = new Reader(body);
  const groups: ReturnType<typeof readGroups<T>> = [];
  readFields(reader, {
    1: [
      WIRE_BYTES,
      () => {
        const group: (typeof groups)[number] = {
          resource: undefined,
          scopes: [],
        };
        reader.message((resourceGroup) =>
          readFields(resourceGroup, {
            1: [
              WIRE_BYTES,
              () => (group.resource = resourceGroup.message(readResource)),
            ],
            2: [
              WIRE_BYTES,
              () => {
                const scoped: (typeof group.scopes)[number] = {
                  scope: undefined,
                  records: [],
                };
                resourceGroup.message((scopeGroup) =>
                  readFields(scopeGroup, {
                    1: [
                      WIRE_BYTES,
                      () => (scoped.scope = scopeGroup.message(readScope)),
                    ],
                    2: [
                      WIRE_BYTES,
                      () => scoped.records.push(scopeGroup.message(readRecord)),
                    ],
                  }),
                );
                group.scopes.push(scoped);
              },
            ],
          }),
        );
        groups.push(group);
      },
    ],
  });
  return groups;
}

/** Decode a protobuf `ExportTraceServiceRequest`. */
export function decodeTracesProtobuf(body: Uint8Array): OtlpTraces {
  return {
    resourceSpans: readGroups(body, readSpan).map(({ resource, scopes }) => ({
      resource,
      scopeSpans: scopes.map(({ scope, records }) => ({
        scope,
        spans: records,
      })),
    })),
  };
}

/** Decode a protobuf `ExportLogsServiceRequest`. */
export function decodeLogsProtobuf(body: Uint8Array): OtlpLogs {
  return {
    resourceLogs: readGroups(body, readLogRecord).map(
      ({ resource, scopes }) => ({
        resource,
        scopeLogs: scopes.map(({ scope, records }) => ({
          scope,
          logRecords: records,
        })),
      }),
    ),
  };
}

type Json = Record<string, unknown>;

const HEX_RE = /^(?:[0-9a-fA-F]{2})*$/;
const INTEGER_RE = /^-?\d+$/;

function jsonObject(value: unknown, what: string): Json {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new OtlpDecodeError(`${what} is not an object`);
  }
  return value as Json;
}

function jsonArray(value: unknown, what: string): unknown[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new OtlpDecodeError(`${what} is not a list`);
  return value;
}

function jsonString(value: unknown, what: string): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string")
    throw new OtlpDecodeError(`${what} is not a string`);
  return value;
}

/** A 64-bit integer, which the JSON mapping writes as a string or a number. */
function jsonInt64(value: unknown, what: string, signed: boolean): bigint {
  if (value === undefined || value === null) return 0n;
  if (
    (typeof value === "number" && Number.isSafeInteger(value)) ||
    (typeof value === "string" && INTEGER_RE.test(value))
  ) {
    const parsed = BigInt(value);
    const wrapped = signed
      ? BigInt.asIntN(64, parsed)
      : BigInt.asUintN(64, parsed);
    if (wrapped === parsed) return parsed;
  }
  throw new OtlpDecodeError(`${what} is not a 64-bit integer`);
}

function jsonInt32(value: unknown, what: string): number {
  if (value === undefined || value === null) return 0;
  if (
    typeof value === "number" &&
    Number.isInteger(value) &&
    Math.abs(value) <= 2 ** 32
  ) {
    return value;
  }
  throw new OtlpDecodeError(`${what} is not an integer`);
}

/** Trace and span IDs, which the OTLP JSON mapping writes as hex. */
function jsonHex(value: unknown, what: string): Uint8Array {
  const text = jsonString(value, what);
  if (!HEX_RE.test(text)) throw new OtlpDecodeError(`${what} is not hex`);
  return Uint8Array.from(Buffer.from(text, "hex"));
}

function jsonAnyValue(raw: unknown, depth: number): OtlpValue | undefined {
  if (depth > MAX_DEPTH) throw new OtlpDecodeError("value nested too deep");
  const value = jsonObject(raw, "value");
  if ("stringValue" in value) {
    return {
      type: "string",
      value: jsonString(value["stringValue"], "stringValue"),
    };
  }
  if ("boolValue" in value) {
    if (typeof value["boolValue"] !== "boolean") {
      throw new OtlpDecodeError("boolValue is not a boolean");
    }
    return { type: "bool", value: value["boolValue"] };
  }
  if ("intValue" in value) {
    return {
      type: "int",
      value: jsonInt64(value["intValue"], "intValue", true),
    };
  }
  if ("doubleValue" in value) {
    const double = value["doubleValue"];
    if (typeof double === "number") return { type: "double", value: double };
    if (double === "NaN" || double === "Infinity" || double === "-Infinity") {
      return { type: "double", value: Number(double) };
    }
    throw new OtlpDecodeError("doubleValue is not a number");
  }
  if ("arrayValue" in value) {
    const array = jsonObject(value["arrayValue"], "arrayValue");
    return {
      type: "array",
      value: jsonArray(array["values"], "arrayValue.values").map((item) =>
        jsonAnyValue(item, depth + 1),
      ),
    };
  }
  if ("kvlistValue" in value) {
    const list = jsonObject(value["kvlistValue"], "kvlistValue");
    return {
      type: "kvlist",
      value: jsonArray(list["values"], "kvlistValue.values").map((item) =>
        jsonKeyValue(item, depth + 1),
      ),
    };
  }
  if ("bytesValue" in value) {
    return {
      type: "bytes",
      value: Uint8Array.from(
        Buffer.from(jsonString(value["bytesValue"], "bytesValue"), "base64"),
      ),
    };
  }
  return;
}

function jsonKeyValue(raw: unknown, depth = 0): OtlpKeyValue {
  const keyValue = jsonObject(raw, "attribute");
  return {
    key: jsonString(keyValue["key"], "attribute key"),
    value:
      keyValue["value"] === undefined || keyValue["value"] === null
        ? undefined
        : jsonAnyValue(keyValue["value"], depth),
  };
}

function jsonAttributes(value: unknown): OtlpKeyValue[] {
  return jsonArray(value, "attributes").map((item) => jsonKeyValue(item));
}

/** Read an OTLP JSON `Resource`. */
export function jsonResource(value: unknown): OtlpResource | undefined {
  if (value === undefined || value === null) return;
  return {
    attributes: jsonAttributes(jsonObject(value, "resource")["attributes"]),
  };
}

/** Read an OTLP JSON `InstrumentationScope`. */
export function jsonScope(value: unknown): OtlpScope | undefined {
  if (value === undefined || value === null) return;
  const scope = jsonObject(value, "scope");
  return {
    name: jsonString(scope["name"], "scope.name"),
    version: jsonString(scope["version"], "scope.version"),
    attributes: jsonAttributes(scope["attributes"]),
  };
}

/** Read one OTLP JSON `Span`. */
export function jsonSpan(raw: unknown): OtlpSpan {
  const span = jsonObject(raw, "span");
  const status =
    span["status"] === undefined || span["status"] === null
      ? undefined
      : jsonObject(span["status"], "status");
  return {
    traceId: jsonHex(span["traceId"], "traceId"),
    spanId: jsonHex(span["spanId"], "spanId"),
    traceState: jsonString(span["traceState"], "traceState"),
    parentSpanId: jsonHex(span["parentSpanId"], "parentSpanId"),
    flags: jsonInt32(span["flags"], "flags"),
    name: jsonString(span["name"], "name"),
    kind: jsonInt32(span["kind"], "kind"),
    startTimeUnixNano: jsonInt64(
      span["startTimeUnixNano"],
      "startTimeUnixNano",
      false,
    ),
    endTimeUnixNano: jsonInt64(
      span["endTimeUnixNano"],
      "endTimeUnixNano",
      false,
    ),
    attributes: jsonAttributes(span["attributes"]),
    links: jsonArray(span["links"], "links").map((item) => {
      const link = jsonObject(item, "link");
      return {
        traceId: jsonHex(link["traceId"], "link.traceId"),
        spanId: jsonHex(link["spanId"], "link.spanId"),
        attributes: jsonAttributes(link["attributes"]),
        flags: jsonInt32(link["flags"], "link.flags"),
      };
    }),
    status: status && {
      message: jsonString(status["message"], "status.message"),
      code: jsonInt32(status["code"], "status.code"),
    },
  };
}

/** Read one OTLP JSON `LogRecord`. */
export function jsonLogRecord(raw: unknown): OtlpLogRecord {
  const log = jsonObject(raw, "log record");
  return {
    timeUnixNano: jsonInt64(log["timeUnixNano"], "timeUnixNano", false),
    observedTimeUnixNano: jsonInt64(
      log["observedTimeUnixNano"],
      "observedTimeUnixNano",
      false,
    ),
    severityNumber: jsonInt32(log["severityNumber"], "severityNumber"),
    severityText: jsonString(log["severityText"], "severityText"),
    body:
      log["body"] === undefined || log["body"] === null
        ? undefined
        : jsonAnyValue(log["body"], 0),
    attributes: jsonAttributes(log["attributes"]),
    traceId: jsonHex(log["traceId"], "traceId"),
    spanId: jsonHex(log["spanId"], "spanId"),
    eventName: jsonString(log["eventName"], "eventName"),
  };
}

function parseJson(body: Uint8Array): Json {
  let parsed: unknown;
  try {
    parsed = JSON.parse(utf8.decode(body));
  } catch {
    throw new OtlpDecodeError("body is not JSON");
  }
  return jsonObject(parsed, "body");
}

/** Decode an OTLP JSON `ExportTraceServiceRequest`. */
export function decodeTracesJson(body: Uint8Array): OtlpTraces {
  return {
    resourceSpans: jsonArray(
      parseJson(body)["resourceSpans"],
      "resourceSpans",
    ).map((item) => {
      const group = jsonObject(item, "resourceSpans");
      return {
        resource: jsonResource(group["resource"]),
        scopeSpans: jsonArray(group["scopeSpans"], "scopeSpans").map(
          (scoped) => {
            const scopeGroup = jsonObject(scoped, "scopeSpans");
            return {
              scope: jsonScope(scopeGroup["scope"]),
              spans: jsonArray(scopeGroup["spans"], "spans").map(jsonSpan),
            };
          },
        ),
      };
    }),
  };
}

/** Decode an OTLP JSON `ExportLogsServiceRequest`. */
export function decodeLogsJson(body: Uint8Array): OtlpLogs {
  return {
    resourceLogs: jsonArray(
      parseJson(body)["resourceLogs"],
      "resourceLogs",
    ).map((item) => {
      const group = jsonObject(item, "resourceLogs");
      return {
        resource: jsonResource(group["resource"]),
        scopeLogs: jsonArray(group["scopeLogs"], "scopeLogs").map((scoped) => {
          const scopeGroup = jsonObject(scoped, "scopeLogs");
          return {
            scope: jsonScope(scopeGroup["scope"]),
            logRecords: jsonArray(scopeGroup["logRecords"], "logRecords").map(
              jsonLogRecord,
            ),
          };
        }),
      };
    }),
  };
}
