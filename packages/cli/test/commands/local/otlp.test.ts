/**
 * OTLP/HTTP ingest for `sentry local`.
 *
 * The conversion is a port of Relay's, so its golden tests are Relay's own:
 * `test/fixtures/local/otlp/relay-*.json` holds the inputs and snapshots of
 * Relay's unit tests, copied by `script/extract-relay-otlp-fixtures.ts`.
 * Rerun that script against a newer Relay to see where the two drifted.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { ATTRIBUTE_METADATA } from "@sentry/conventions/attributes";
import { BinaryWriter, WireType } from "@bufbuild/protobuf/wire";
import { describe, expect, test } from "vitest";
import { attributeRenames } from "../../../script/generate-attribute-renames.js";
import { envelopeSender } from "../../../src/commands/local/envelope.js";
import { createLocalControlPlane } from "../../../src/commands/local/control-plane.js";
import {
  bodyToString,
  clientSampleRateFromTraceState,
  otelToSentryLog,
  otelToSentrySpan,
  otelValueToAttribute,
  resourcePlatform,
  severityToLevel,
} from "../../../src/commands/local/otlp-convert.js";
import {
  deriveSpanOp,
  normalizeAttributeNames,
  normalizeSpan,
} from "../../../src/commands/local/otlp-normalize.js";
import {
  decodeLogsJson,
  decodeLogsProtobuf,
  decodeTracesJson,
  decodeTracesProtobuf,
  fromOtlpJson,
} from "../../../src/commands/local/otlp-wire.js";
import {
  type AnyValue,
  InstrumentationScope,
} from "../../../src/generated/otlp/opentelemetry/proto/common/v1/common.js";
import { LogRecord } from "../../../src/generated/otlp/opentelemetry/proto/logs/v1/logs.js";
import { Resource } from "../../../src/generated/otlp/opentelemetry/proto/resource/v1/resource.js";
import { Span } from "../../../src/generated/otlp/opentelemetry/proto/trace/v1/trace.js";
import { createLocalRetentionBuffer } from "../../../src/commands/local/retention-buffer.js";
import { buildApp } from "../../../src/commands/local/server.js";
import renames from "../../../src/generated/attribute-renames.json" with { type: "json" };

const FIXTURES = join(import.meta.dirname, "../../fixtures/local/otlp");

/** Relay's fixtures hold one OTLP JSON message each. */
const jsonSpan = (raw: unknown) => fromOtlpJson(Span, raw);
const jsonLogRecord = (raw: unknown) => fromOtlpJson(LogRecord, raw);
const jsonResource = (raw: unknown) =>
  raw === undefined ? undefined : fromOtlpJson(Resource, raw);
const jsonScope = (raw: unknown) => fromOtlpJson(InstrumentationScope, raw);

/** Write a length-delimited message as field `field`. */
function writeMessage(
  writer: BinaryWriter,
  field: number,
  fields: (writer: BinaryWriter) => void,
): void {
  writer.tag(field, WireType.LengthDelimited).fork();
  fields(writer);
  writer.join();
}

/** An `AnyValue` with `int_value` (field 3). */
const writeInt = (value: bigint) => (writer: BinaryWriter) => {
  writer.tag(3, WireType.Varint).int64(value);
};

/** A `KeyValue` (`key` is field 1, `value` field 2) as field `field`. */
const writeKeyValue =
  (field: number, key: string, value: (writer: BinaryWriter) => void) =>
  (writer: BinaryWriter) => {
    writeMessage(writer, field, (kv) => {
      kv.tag(1, WireType.LengthDelimited).string(key);
      writeMessage(kv, 2, value);
    });
  };

type RelayCase = {
  name: string;
  input: unknown;
  resource?: unknown;
  scope?: { name: string; version: string };
  redacted?: string[];
  expected: Record<string, unknown>;
};

function fixture(name: string): { source: string; cases: RelayCase[] } {
  return JSON.parse(readFileSync(join(FIXTURES, name), "utf8"));
}

/**
 * Relay's snapshot as Local writes it: without `_meta`, which records
 * Relay's validation errors, and without the fields those errors emptied.
 */
function withoutMeta(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutMeta);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, item]) =>
      key === "_meta" || item === null ? [] : [[key, withoutMeta(item)]],
    ),
  );
}

function scopeOf(testCase: RelayCase) {
  return testCase.scope && { ...testCase.scope, attributes: [] };
}

describe("Relay's span conversion tests", () => {
  const { source, cases } = fixture("relay-spans.json");

  test("come from the pinned Relay commit", () => {
    expect(source).toContain("ddfba7e8bb1bda5ff9e410c062443227e426bc26");
    expect(cases.length).toBeGreaterThanOrEqual(14);
  });

  test.each(cases.map((testCase) => [testCase.name, testCase] as const))(
    "%s",
    (_name, testCase) => {
      const span = otelToSentrySpan(
        jsonSpan(testCase.input),
        jsonResource(testCase.resource),
        scopeOf(testCase),
      );
      expect(span).toEqual(withoutMeta(testCase.expected));
    },
  );
});

describe("Relay's log conversion tests", () => {
  const { source, cases } = fixture("relay-logs.json");

  test("come from the pinned Relay commit", () => {
    expect(source).toContain("ddfba7e8bb1bda5ff9e410c062443227e426bc26");
    expect(cases.length).toBeGreaterThanOrEqual(8);
  });

  test.each(cases.map((testCase) => [testCase.name, testCase] as const))(
    "%s",
    (_name, testCase) => {
      const log = otelToSentryLog(
        jsonLogRecord(testCase.input),
        jsonResource(testCase.resource),
        scopeOf(testCase),
      );
      const expected = withoutMeta(testCase.expected) as Record<
        string,
        unknown
      >;
      // Relay gives a log without a valid trace ID a random one; Local
      // leaves it out, so each such log does not become a trace of its own.
      if (testCase.redacted?.includes(".trace_id")) delete expected["trace_id"];
      expect(log).toEqual(expected);
    },
  );

  test("a log without any timestamp is stamped when it arrives", () => {
    const log = otelToSentryLog(
      jsonLogRecord({ body: { stringValue: "now" } }),
      undefined,
      undefined,
      () => 1_700_000_000_123,
    );
    expect(log.timestamp).toBe(1_700_000_000.123);
  });
});

describe("Relay's value tests", () => {
  const value = (raw: unknown): AnyValue | undefined =>
    jsonLogRecord({ body: raw }).body;

  test("client sample rates from tracestate (client_sample_rate_from_trace_state_*)", () => {
    expect(clientSampleRateFromTraceState("ot=th:0")).toBe(1);
    expect(clientSampleRateFromTraceState("ot=th:c")).toBe(0.25);
    expect(clientSampleRateFromTraceState("vendor=a,ot=th:8;rv:abcdef")).toBe(
      0.5,
    );
    expect(clientSampleRateFromTraceState("ot=th:fd70a3d70a3d71")).toBeCloseTo(
      0.01,
    );
    for (const invalid of [
      "",
      "ot=p:8;r:62",
      "ot=th:",
      "ot=th:zzzz",
      "ot=th:C",
      "ot=th:c;th:0",
      "ot=th:123456789012345",
      "vendor=th:c",
    ]) {
      expect(clientSampleRateFromTraceState(invalid)).toBeUndefined();
    }
  });

  test("a tracestate rate does not replace sentry.client_sample_rate (parse_span_client_sample_rate_attribute_takes_precedence)", () => {
    const span = otelToSentrySpan(
      jsonSpan({
        traceId: "89143b0763095bd9c9955e8175d1fb23",
        spanId: "e342abb1214ca181",
        traceState: "ot=th:c",
        attributes: [
          { key: "sentry.client_sample_rate", value: { doubleValue: 0.1 } },
        ],
      }),
      undefined,
      undefined,
    );
    expect(span?.attributes["sentry.client_sample_rate"]).toEqual({
      type: "double",
      value: 0.1,
    });
  });

  test("log bodies as text (test_otel_body_*)", () => {
    expect(bodyToString(value({ stringValue: "hello world" }))).toBe(
      "hello world",
    );
    expect(bodyToString(value({ boolValue: true }))).toBe("true");
    expect(bodyToString(value({ intValue: "42" }))).toBe("42");
    expect(bodyToString(value({ doubleValue: 3.14 }))).toBe("3.14");
    expect(
      bodyToString(
        value({ bytesValue: Buffer.from("hello bytes").toString("base64") }),
      ),
    ).toBe("hello bytes");
    expect(
      bodyToString(
        value({
          arrayValue: {
            values: [
              { stringValue: "a" },
              { intValue: "1" },
              { doubleValue: 1 },
            ],
          },
        }),
      ),
    ).toBe('["a",1,1.0]');
    expect(
      bodyToString(
        value({
          kvlistValue: {
            values: [
              { key: "key1", value: { stringValue: "value1" } },
              { key: "key2", value: { intValue: "42" } },
            ],
          },
        }),
      ),
    ).toBe('{"key1":"value1","key2":42}');
  });

  test("severity numbers, else severity text (parse_otel_log_severity_mapping)", () => {
    expect(
      [
        [1, "trace"],
        [5, "debug"],
        [9, "info"],
        [13, "warn"],
        [17, "error"],
        [21, "fatal"],
        [0, "warning"],
        [0, "unknown"],
      ].map(([number, text]) => severityToLevel(Number(number), String(text))),
    ).toEqual([
      "trace",
      "debug",
      "info",
      "warn",
      "error",
      "fatal",
      "warn",
      "info",
    ]);
  });

  test("resource and scope attributes, prefixed (test_scope_attributes)", () => {
    const log = otelToSentryLog(
      jsonLogRecord({ body: { stringValue: "scoped" } }),
      jsonResource({
        attributes: [
          { key: "service.name", value: { stringValue: "test-service" } },
          { key: "the.answer", value: { stringValue: "foobar" } },
        ],
      }),
      jsonScope({
        name: "Eins Name",
        version: "123.42",
        attributes: [
          { key: "the.answer", value: { intValue: "42" } },
          // Clashes with `instrumentation.name`, which wins.
          { key: "name", value: { stringValue: "oops" } },
        ],
      }),
    );
    expect(log.attributes).toMatchObject({
      "instrumentation.name": { type: "string", value: "Eins Name" },
      "instrumentation.the.answer": { type: "integer", value: 42 },
      "instrumentation.version": { type: "string", value: "123.42" },
      "resource.service.name": { type: "string", value: "test-service" },
      "resource.the.answer": { type: "string", value: "foobar" },
    });
  });

  test("platforms from telemetry.sdk.language (test_otel_resource_to_attribute_*)", () => {
    const platform = (attributes: unknown[]) =>
      resourcePlatform(jsonResource({ attributes }));
    expect(platform([])).toBeUndefined();
    const language = (value: string) => [
      { key: "telemetry.sdk.language", value: { stringValue: value } },
    ];
    expect(platform(language("foo"))).toBe("foo");
    expect(platform(language("nodejs"))).toBe("node");
  });

  test("attribute values (relay-otel test_*_value)", () => {
    expect(otelValueToAttribute(value({ intValue: "-7" }))).toEqual({
      type: "integer",
      value: -7,
    });
    expect(
      otelValueToAttribute(
        value({
          arrayValue: {
            values: [
              { stringValue: "a" },
              { arrayValue: { values: [{ stringValue: "nested" }] } },
              { kvlistValue: { values: [] } },
              { boolValue: false },
            ],
          },
        }),
      ),
    ).toEqual({ type: "array", value: ["a", false] });
    expect(
      otelValueToAttribute(
        value({
          kvlistValue: {
            values: [
              { key: "b", value: { doubleValue: 2 } },
              { key: "a", value: { arrayValue: { values: [] } } },
              { key: "c", value: { boolValue: true } },
            ],
          },
        }),
      ),
    ).toEqual({ type: "string", value: '{"b":2.0,"c":true}' });
    expect(
      otelValueToAttribute(
        value({ bytesValue: Buffer.from([0xff]).toString("base64") }),
      ),
    ).toBeUndefined();
  });
});

/**
 * Protobuf bodies built with `opentelemetry-proto` from the inputs of
 * Relay's integration tests `test_spansv2_otel.py::test_span_ingestion` and
 * `test_otlp_logs.py::test_otlp_logs_conversion`, with fixed timestamps.
 */
const PROTOBUF = JSON.parse(
  readFileSync(join(FIXTURES, "relay-integration-protobuf.json"), "utf8"),
) as { traces: string; logs: string };

const TRACES_JSON = {
  resourceSpans: [
    {
      resource: {
        attributes: [{ key: "company", value: { stringValue: "Relay Corp" } }],
      },
      scopeSpans: [
        {
          scope: { name: "my_scope_name", version: "13.37" },
          spans: [
            {
              traceId: "89143b0763095bd9c9955e8175d1fb24",
              spanId: "f0b809703e783d00",
              parentSpanId: "f0f0f0abcdef1234",
              name: "A Proto Span",
              startTimeUnixNano: "1700000000000000000",
              endTimeUnixNano: "1700000000500000000",
              flags: 768,
              kind: 2,
              attributes: [
                {
                  key: "ui.component_name",
                  value: { stringValue: "MyComponent" },
                },
              ],
              links: [
                {
                  traceId: "89143b0763095bd9c9955e8175d1fb24",
                  spanId: "e0b809703e783d01",
                  attributes: [
                    {
                      key: "link_str_key",
                      value: { stringValue: "link_str_value" },
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};

const LOGS_JSON = {
  resourceLogs: [
    {
      resource: {
        attributes: [
          { key: "service.name", value: { stringValue: "test-service" } },
        ],
      },
      scopeLogs: [
        {
          scope: { name: "test-library" },
          logRecords: [
            {
              timeUnixNano: "1700000000000000000",
              observedTimeUnixNano: "1700000000000000000",
              severityNumber: 10,
              severityText: "Information",
              traceId: "5B8EFFF798038103D269B633813FC60C",
              spanId: "EEE19B7EC3C1B174",
              body: { stringValue: "Example log record" },
              attributes: [
                {
                  key: "string.attribute",
                  value: { stringValue: "some string" },
                },
                { key: "boolean.attribute", value: { boolValue: true } },
                { key: "int.attribute", value: { intValue: "10" } },
                { key: "double.attribute", value: { doubleValue: 637.704 } },
                {
                  key: "array.attribute",
                  value: {
                    arrayValue: {
                      values: [
                        { stringValue: "first" },
                        { stringValue: "second" },
                      ],
                    },
                  },
                },
                {
                  key: "map.attribute",
                  value: {
                    kvlistValue: {
                      values: [
                        {
                          key: "nested.key",
                          value: { stringValue: "nested value" },
                        },
                      ],
                    },
                  },
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};

const jsonBody = (value: unknown) => Buffer.from(JSON.stringify(value));

/** A body as a plain `Uint8Array`, whose slices compare equal to decoded hex IDs. */
const protobufBytes = (base64: string) =>
  Uint8Array.from(Buffer.from(base64, "base64"));

describe("OTLP request decoding", () => {
  test("protobuf and JSON bodies of the same traces decode alike", () => {
    expect(decodeTracesProtobuf(protobufBytes(PROTOBUF.traces))).toEqual(
      decodeTracesJson(jsonBody(TRACES_JSON)),
    );
  });

  test("protobuf and JSON bodies of the same logs decode alike", () => {
    expect(decodeLogsProtobuf(protobufBytes(PROTOBUF.logs))).toEqual(
      decodeLogsJson(jsonBody(LOGS_JSON)),
    );
  });

  test("an empty protobuf body is an empty request", () => {
    expect(decodeTracesProtobuf(new Uint8Array(0)).resourceSpans).toEqual([]);
  });

  test("keeps 64-bit integers past 2^53 exact, in protobuf and JSON", () => {
    const big = 2n ** 53n + 1n;
    const min = -(2n ** 63n);
    const attributes = [
      { key: "big", value: { intValue: big.toString() } },
      { key: "min", value: { intValue: min.toString() } },
      { key: "safe", value: { intValue: "42" } },
      {
        key: "list",
        value: { arrayValue: { values: [{ intValue: big.toString() }] } },
      },
      {
        key: "map",
        value: {
          kvlistValue: {
            values: [{ key: "big", value: { intValue: big.toString() } }],
          },
        },
      },
    ];
    const json = {
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: [
                {
                  traceId: "89143b0763095bd9c9955e8175d1fb24",
                  spanId: "f0b809703e783d00",
                  attributes,
                },
              ],
            },
          ],
        },
      ],
    };
    // The same request as protobuf: resource_spans (1) > scope_spans (2) >
    // spans (2) > trace_id (1), span_id (2), attributes (9).
    const writer = new BinaryWriter();
    writeMessage(writer, 1, (resourceSpans) =>
      writeMessage(resourceSpans, 2, (scopeSpans) =>
        writeMessage(scopeSpans, 2, (span) => {
          span
            .tag(1, WireType.LengthDelimited)
            .bytes(Buffer.from("89143b0763095bd9c9955e8175d1fb24", "hex"));
          span
            .tag(2, WireType.LengthDelimited)
            .bytes(Buffer.from("f0b809703e783d00", "hex"));
          writeKeyValue(9, "big", writeInt(big))(span);
          writeKeyValue(9, "min", writeInt(min))(span);
          writeKeyValue(9, "safe", writeInt(42n))(span);
          // array_value (5) > values (1); kvlist_value (6) > values (1).
          writeKeyValue(9, "list", (value) =>
            writeMessage(value, 5, (array) =>
              writeMessage(array, 1, writeInt(big)),
            ),
          )(span);
          writeKeyValue(9, "map", (value) =>
            writeMessage(value, 6, writeKeyValue(1, "big", writeInt(big))),
          )(span);
        }),
      ),
    );
    const fromJson = decodeTracesJson(jsonBody(json));
    const fromProtobuf = decodeTracesProtobuf(writer.finish());
    expect(fromProtobuf).toEqual(fromJson);

    const otlpSpan = fromProtobuf.resourceSpans[0]?.scopeSpans[0]?.spans[0];
    if (!otlpSpan) throw new Error("no span decoded");
    expect(
      otelToSentrySpan(otlpSpan, undefined, undefined)?.attributes,
    ).toMatchObject({
      big: { type: "integer", value: "9007199254740993" },
      min: { type: "integer", value: "-9223372036854775808" },
      safe: { type: "integer", value: 42 },
      list: { type: "array", value: ["9007199254740993"] },
      map: { type: "string", value: '{"big":9007199254740993}' },
    });
    expect(
      bodyToString(
        fromOtlpJson(LogRecord, { body: { intValue: big.toString() } }).body,
      ),
    ).toBe("9007199254740993");
  });

  test("rejects truncated protobuf and malformed JSON", () => {
    const traces = Buffer.from(PROTOBUF.traces, "base64");
    expect(() =>
      decodeTracesProtobuf(traces.subarray(0, traces.length - 3)),
    ).toThrow();
    expect(() => decodeTracesJson(Buffer.from("{"))).toThrow();
    expect(() =>
      decodeTracesJson(
        jsonBody({
          resourceSpans: [{ scopeSpans: [{ spans: [{ traceId: "zz" }] }] }],
        }),
      ),
    ).toThrow("traceId is not hex");
  });
});

describe("Local normalization", () => {
  test("the generated renames are the conventions' renaming deprecations", () => {
    expect(renames).toEqual(attributeRenames());
    expect(renames["http.method"]).toEqual(["http.request.method", "backfill"]);
    expect(ATTRIBUTE_METADATA["db.statement"].deprecation?.status).toBe(
      "normalize",
    );
  });

  test("moves normalize deprecations, copies backfill ones, and keeps present replacements", () => {
    const attributes = {
      "db.statement": { type: "string", value: "SELECT 1" },
      "http.method": { type: "string", value: "GET" },
      "db.system": { type: "string", value: "postgresql" },
      "db.system.name": { type: "string", value: "kept" },
      "url.path.params.id": { type: "string", value: "42" },
    } as const;
    const normalized = structuredClone(attributes) as Parameters<
      typeof normalizeAttributeNames
    >[0];
    normalizeAttributeNames(normalized);
    expect(normalized).toEqual({
      "db.query.text": { type: "string", value: "SELECT 1" },
      "http.method": { type: "string", value: "GET" },
      "http.request.method": { type: "string", value: "GET" },
      "db.system": { type: "string", value: "postgresql" },
      "db.system.name": { type: "string", value: "kept" },
      "url.path.params.id": { type: "string", value: "42" },
      "url.path.parameter.id": { type: "string", value: "42" },
    });
  });

  test("derives sentry.op as Relay's derive_op_for_v2_span", () => {
    const op = (attributes: Record<string, string>) =>
      deriveSpanOp(
        Object.fromEntries(
          Object.entries(attributes).map(([key, value]) => [
            key,
            { type: "string" as const, value },
          ]),
        ),
      );
    expect(op({ "http.request.method": "GET", "sentry.kind": "client" })).toBe(
      "http.client",
    );
    expect(op({ "http.request.method": "GET", "sentry.kind": "server" })).toBe(
      "http.server",
    );
    expect(op({ "http.request.method": "GET" })).toBe("http");
    expect(
      op({ "http.request.method": "GET", "sentry.http.prefetch": "1" }),
    ).toBe("http.prefetch");
    expect(op({ "db.system.name": "postgresql" })).toBe("db");
    expect(
      op({ "gen_ai.operation.name": "chat", "gen_ai.provider.name": "openai" }),
    ).toBe("gen_ai.chat");
    expect(op({ "gen_ai.provider.name": "openai" })).toBe("default");
    expect(op({ "gen_ai.provider.name": "openai", "rpc.service": "a.B" })).toBe(
      "rpc",
    );
    expect(op({ "messaging.system": "kafka" })).toBe("message");
    expect(op({ "faas.trigger": "timer" })).toBe("timer");
    expect(op({})).toBe("default");
  });

  test("names a nameless span from the conventions' templates", () => {
    const span = otelToSentrySpan(
      jsonSpan({
        traceId: "89143b0763095bd9c9955e8175d1fb24",
        spanId: "f0b809703e783d00",
        attributes: [
          {
            key: "gen_ai.operation.name",
            value: { stringValue: "invoke_agent" },
          },
          { key: "gen_ai.agent.name", value: { stringValue: "Weather" } },
        ],
      }),
      undefined,
      undefined,
    );
    if (!span) throw new Error("no span converted");
    expect(span.name).toBeUndefined();
    normalizeSpan(span);
    expect(span.attributes["sentry.op"]).toEqual({
      type: "string",
      value: "gen_ai.invoke_agent",
    });
    expect(span.name).toBe("invoke_agent Weather");
  });
});

type StoredEnvelope = [
  Record<string, unknown>,
  [Record<string, unknown>, { items: Record<string, unknown>[] }][],
];

/** The only item of the only envelope in `buffer`. */
function storedItem(
  buffer: ReturnType<typeof createLocalRetentionBuffer>["buffer"],
): StoredEnvelope[1][number] {
  const envelopes = buffer
    .read({ all: true })
    .map(
      (container) =>
        container.getParsedEnvelope()?.envelope as unknown as StoredEnvelope,
    );
  expect(envelopes).toHaveLength(1);
  const items = envelopes[0]?.[1] ?? [];
  expect(items).toHaveLength(1);
  const [item] = items;
  if (!item) throw new Error("no item stored");
  return item;
}

describe("OTLP/HTTP on a receiver", () => {
  const post = (
    app: ReturnType<typeof buildApp>,
    path: string,
    body: BodyInit,
    headers: Record<string, string>,
  ) =>
    app.request(`http://localhost:8969${path}`, {
      method: "POST",
      body,
      headers,
    });

  test("takes protobuf traces at /stream/v1/traces as a span v2 item", async () => {
    const { buffer } = createLocalRetentionBuffer(10);
    const app = buildApp(buffer);
    const response = await post(
      app,
      "/stream/v1/traces",
      Buffer.from(PROTOBUF.traces, "base64"),
      { "Content-Type": "application/x-protobuf" },
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/x-protobuf");
    expect((await response.arrayBuffer()).byteLength).toBe(0);
    const [itemHeader, payload] = storedItem(buffer);
    expect(itemHeader).toMatchObject({
      type: "span",
      item_count: 1,
      content_type: "application/vnd.sentry.items.span.v2+json",
    });
    // The conversion part of the span Relay's test_span_ingestion stores.
    expect(payload.items[0]).toEqual({
      trace_id: "89143b0763095bd9c9955e8175d1fb24",
      parent_span_id: "f0f0f0abcdef1234",
      span_id: "f0b809703e783d00",
      name: "A Proto Span",
      status: "ok",
      is_segment: true,
      start_timestamp: 1_700_000_000,
      end_timestamp: 1_700_000_000.5,
      links: [
        {
          trace_id: "89143b0763095bd9c9955e8175d1fb24",
          span_id: "e0b809703e783d01",
          sampled: false,
          attributes: {
            link_str_key: { type: "string", value: "link_str_value" },
          },
        },
      ],
      attributes: {
        "instrumentation.name": { type: "string", value: "my_scope_name" },
        "instrumentation.version": { type: "string", value: "13.37" },
        "resource.company": { type: "string", value: "Relay Corp" },
        "sentry.is_remote": { type: "boolean", value: true },
        "sentry.op": { type: "string", value: "default" },
        "sentry.origin": { type: "string", value: "auto.otlp.spans" },
        "sentry.segment.id": { type: "string", value: "f0b809703e783d00" },
        "sentry.segment.name": { type: "string", value: "A Proto Span" },
        "sentry.kind": { type: "string", value: "server" },
        "ui.component_name": { type: "string", value: "MyComponent" },
      },
    });
  });

  test.each([
    ["traces", "/stream/app/api/v1/traces", PROTOBUF.traces],
    ["logs", "/stream/app/my%20api/v1/logs/", PROTOBUF.logs],
  ])("takes %s on an app's path, and knows the app", async (_, path, body) => {
    const { buffer } = createLocalRetentionBuffer(10);
    const response = await post(
      buildApp(buffer),
      path,
      Buffer.from(body, "base64"),
      { "Content-Type": "application/x-protobuf" },
    );

    expect(response.status).toBe(200);
    expect(
      buffer
        .read({ all: true })
        .map((container) =>
          envelopeSender(container.getParsedEnvelope()?.envelope[0] ?? {}),
        ),
    ).toEqual([path.includes("my%20api") ? "my api" : "api"]);
  });

  test("takes gzipped JSON logs at /stream/v1/logs/ as a log item", async () => {
    const { buffer } = createLocalRetentionBuffer(10);
    const response = await post(
      buildApp(buffer),
      "/stream/v1/logs/",
      gzipSync(jsonBody(LOGS_JSON)),
      {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Encoding": "gzip",
      },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({});
    const [itemHeader, payload] = storedItem(buffer);
    expect(itemHeader).toMatchObject({ type: "log", item_count: 1 });
    expect(payload.items[0]).toEqual({
      timestamp: 1_700_000_000,
      trace_id: "5b8efff798038103d269b633813fc60c",
      span_id: "eee19b7ec3c1b174",
      level: "info",
      body: "Example log record",
      attributes: {
        "array.attribute": { type: "array", value: ["first", "second"] },
        "boolean.attribute": { type: "boolean", value: true },
        "double.attribute": { type: "double", value: 637.704 },
        "instrumentation.name": { type: "string", value: "test-library" },
        "instrumentation.version": { type: "string", value: "" },
        "int.attribute": { type: "integer", value: 10 },
        "map.attribute": {
          type: "string",
          value: '{"nested.key":"nested value"}',
        },
        "resource.service.name": { type: "string", value: "test-service" },
        "sentry.origin": { type: "string", value: "auto.otlp.logs" },
        "string.attribute": { type: "string", value: "some string" },
      },
    });
  });

  test("answers errors with a google.rpc.Status in the request's format, as Relay", async () => {
    const { buffer } = createLocalRetentionBuffer(10);
    const app = buildApp(buffer);

    const unsupported = await post(app, "/stream/v1/traces", "", {
      "Content-Type": "text/plain",
    });
    expect(unsupported.status).toBe(415);
    expect(await unsupported.json()).toMatchObject({ code: 3 });

    const invalidJson = await post(app, "/stream/v1/logs", "{", {
      "Content-Type": "application/json",
    });
    expect(invalidJson.status).toBe(400);
    expect(await invalidJson.json()).toMatchObject({ code: 3 });

    const invalidProtobuf = await post(
      app,
      "/stream/v1/traces",
      Uint8Array.of(0x0a, 0x05),
      {
        "Content-Type": "application/x-protobuf",
      },
    );
    expect(invalidProtobuf.status).toBe(400);
    expect(invalidProtobuf.headers.get("content-type")).toBe(
      "application/x-protobuf",
    );
    // Field 1 (code) = 3, then field 2 (message).
    expect([
      ...new Uint8Array(await invalidProtobuf.arrayBuffer()).subarray(0, 3),
    ]).toEqual([0x08, 0x03, 0x12]);

    const empty = await post(
      app,
      "/stream/v1/traces",
      jsonBody({ resourceSpans: [] }),
      {
        "Content-Type": "application/json",
      },
    );
    expect(empty.status).toBe(200);
    expect(buffer.read({ all: true })).toHaveLength(0);
  });

  test("drops spans of the exporter's own requests to Local", async () => {
    const { buffer } = createLocalRetentionBuffer(10);
    const span = (spanId: string, url: string) => ({
      traceId: "89143b0763095bd9c9955e8175d1fb24",
      spanId,
      kind: 3,
      attributes: [
        { key: "http.request.method", value: { stringValue: "POST" } },
        { key: "url.full", value: { stringValue: url } },
      ],
    });
    await post(
      buildApp(buffer),
      "/stream/v1/traces",
      jsonBody({
        resourceSpans: [
          {
            scopeSpans: [
              {
                spans: [
                  span(
                    "0000000000000001",
                    "http://localhost:8969/stream/v1/traces",
                  ),
                  span("0000000000000002", "https://example.com/api"),
                ],
              },
            ],
          },
        ],
      }),
      { "Content-Type": "application/json" },
    );
    const [, payload] = storedItem(buffer);
    expect(payload.items.map((item) => item["span_id"])).toEqual([
      "0000000000000002",
    ]);
  });
});

describe("OTLP/HTTP on a daemon session", () => {
  test("takes traces and logs under the session URL, and only from loopback origins", async () => {
    const plane = createLocalControlPlane({ controlToken: "otlp-test" });
    const session = plane.sessionStore.create({ label: "otel", cwd: "/work" });
    const post = (path: string, headers: Record<string, string> = {}) =>
      plane.app.request(`http://127.0.0.1:8969/stream/${session.id}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/x-protobuf", ...headers },
        body: Buffer.from(
          PROTOBUF[path.includes("logs") ? "logs" : "traces"],
          "base64",
        ),
      });

    expect((await post("/v1/traces")).status).toBe(200);
    expect((await post("/v1/logs/")).status).toBe(200);
    expect(
      (await post("/v1/traces", { Origin: "https://example.com" })).status,
    ).toBe(403);
    expect(
      (
        await plane.app.request(
          "http://127.0.0.1:8969/stream/missing/v1/traces",
          {
            method: "POST",
            body: "",
          },
        )
      ).status,
    ).toBe(404);
    const types = plane.sessionStore
      .getBuffer(session.id)
      .read({ all: true })
      .map((container) => container.getEventTypes());
    expect(types).toEqual(expect.arrayContaining([["log"], ["span"]]));
    expect(types).toHaveLength(2);

    plane.sessionStore.close(session.id);
    const closed = await post("/v1/traces");
    expect(closed.status).toBe(410);
    expect(closed.headers.get("content-type")).toBe("application/x-protobuf");
  });

  test("takes traces and logs at a process's URL, and records which process sent them", async () => {
    const plane = createLocalControlPlane({ controlToken: "otlp-test" });
    const session = plane.sessionStore.create({ label: "otel", cwd: "/work" });
    const responses = await Promise.all(
      (["traces", "logs"] as const).map(
        async (signal) =>
          await plane.app.request(
            `http://127.0.0.1:8969/stream/${session.id}/process/api/v1/${signal}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/x-protobuf" },
              body: Buffer.from(PROTOBUF[signal], "base64"),
            },
          ),
      ),
    );
    expect(responses.map(({ status }) => status)).toEqual([200, 200]);
    const processes = plane.sessionStore
      .getBuffer(session.id)
      .read({ all: true })
      .map((container) => container.getParsedEnvelope()?.process);
    expect(processes).toEqual(["api", "api"]);
  });
});
