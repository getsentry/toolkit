/**
 * Unit tests for local dev server formatters.
 *
 * Note: Core invariants (never-throw, sanitization round-trips, filter
 * emptiness) are tested via property-based tests in local.property.test.ts.
 * These tests focus on specific output formatting and edge cases.
 */

import { describe, expect, test } from "vitest";
import type { FilterValue } from "../../../src/lib/formatters/local.js";
import {
  envelopeHasTelemetry,
  extractTraceId,
  formatAttributeTable,
  formatEnvelopeLines,
  formatEnvelopeRecords,
  formatErrorItem,
  formatItem,
  formatItemRecords,
  formatLocalControlResult,
  formatSingleLog,
  formatSingleSpan,
  formatSpanItem,
  formatTime,
  formatTransactionItem,
  inferSource,
  isItemIncluded,
  itemTypeToFilterCategory,
} from "../../../src/lib/formatters/local.js";
import { createReceiverEnvelope } from "../../../src/commands/local/envelope.js";
import { summarizeEnvelope } from "../../../src/commands/local/event-summary.js";
import { parseEventTimestamp } from "../../../src/commands/local/timestamp.js";
import { stripAnsi } from "../../../src/lib/formatters/plain-detect.js";
import { at } from "../../helpers.js";
import {
  goPanicEvent,
  rubyExceptionEvent,
} from "../../fixtures/local-sdk-events.js";

describe("formatTime", () => {
  test("formats epoch seconds", () => {
    const result = formatTime(1_700_000_000);
    expect(result).toMatch(/^\d{2}:\d{2}:\d{2}$/);
  });

  test("formats ISO string", () => {
    const result = formatTime("2024-01-15T12:30:45Z");
    expect(result).toMatch(/^\d{2}:\d{2}:\d{2}$/);
  });

  test("returns current time for NaN (NaN is falsy)", () => {
    // NaN is falsy, so !timestamp is true → uses new Date()
    const result = formatTime(Number.NaN);
    expect(result).toMatch(/^\d{2}:\d{2}:\d{2}$/);
  });

  test("returns ??:??:?? for unparseable string", () => {
    expect(formatTime("not-a-date")).toBe("??:??:??");
  });

  test("returns current time when missing", () => {
    const result = formatTime();
    expect(result).toMatch(/^\d{2}:\d{2}:\d{2}$/);
  });

  test("returns current time for undefined", () => {
    const result = formatTime(undefined);
    expect(result).toMatch(/^\d{2}:\d{2}:\d{2}$/);
  });
});

describe("formatErrorItem", () => {
  const serverHeader = { sdk: { name: "sentry.node" } };

  test("formats error with exception values", () => {
    const event = {
      timestamp: 1_700_000_000,
      exception: {
        values: [{ type: "TypeError", value: "x is not a function" }],
      },
    };
    const result = stripAnsi(formatErrorItem(event, serverHeader));
    expect(result).toContain("[ERROR]");
    expect(result).toContain("TypeError: x is not a function");
  });

  test("shows a message event without an exception type", () => {
    const event = {
      timestamp: 1_700_000_000,
      message: "Something went wrong",
    };
    const result = stripAnsi(formatErrorItem(event, serverHeader));
    expect(result).toContain("[ERROR]   [SERVER]  Something went wrong");
    expect(result).not.toContain("Error: Something went wrong");
  });

  test("reads a sentry-go exception list and its abs_path frames", () => {
    const result = stripAnsi(
      formatErrorItem(goPanicEvent, { sdk: goPanicEvent.sdk }),
    );
    expect(result).toContain(
      "*errors.errorString: order 7 not found [main.go:47] [handleOrder]",
    );
  });

  test("drops the class name Ruby appends to the message", () => {
    const result = stripAnsi(
      formatErrorItem(rubyExceptionEvent, { sdk: rubyExceptionEvent.sdk }),
    );
    expect(result).toContain("OrderNotFound: order 7 not found [");
    expect(result).not.toContain("(OrderNotFound)");
  });

  test("drops the class name from the first line of a multi-line Ruby message", () => {
    const event = {
      ...rubyExceptionEvent,
      exception: {
        values: [
          {
            ...rubyExceptionEvent.exception.values[0],
            type: "NoMethodError",
            value:
              "undefined method 'name' for nil (NoMethodError)\n\n    user.name\n        ^^^^^",
          },
        ],
      },
    };
    const result = stripAnsi(formatErrorItem(event, { sdk: event.sdk }));
    expect(result).toContain("NoMethodError: undefined method 'name' for nil");
    expect(result).not.toContain("(NoMethodError)");
  });

  test.each([
    [{ value: null }, "[ERROR]   [SERVER]  Error: Unknown error"],
    [{ value: 42 }, "[ERROR]   [SERVER]  Error: 42"],
    [{ value: true }, "[ERROR]   [SERVER]  Error: true"],
    [{ value: { code: 7 } }, '[ERROR]   [SERVER]  Error: {"code":7}'],
  ])("an untyped exception with value %j is not a message", (value, line) => {
    const event = { timestamp: 1_700_000_000, exception: { values: [value] } };
    expect(stripAnsi(formatErrorItem(event, serverHeader))).toContain(line);
  });

  test.each([
    [
      {
        exception: { values: [{ type: "TypeError", value: "x is undefined" }] },
      },
      "[ERROR]   [SERVER]  TypeError: x is undefined",
    ],
    [
      {
        level: "warning",
        message: "Checkout retry limit reached",
        exception: {
          values: [
            {
              value: "Checkout retry limit reached",
              mechanism: { type: "generic", handled: true, synthetic: true },
            },
          ],
        },
      },
      "[WARNING] [SERVER]  Checkout retry limit reached",
    ],
    [
      { logentry: { formatted: "Payment failed for order 42" } },
      "[ERROR]   [SERVER]  Payment failed for order 42",
    ],
    [
      {
        logentry: { message: "Checkout failed" },
        exception: {
          values: [{ type: "ZeroDivisionError", value: "division by zero" }],
        },
      },
      "[ERROR]   [SERVER]  ZeroDivisionError: division by zero",
    ],
    [
      { exception: { values: [{ type: "ValueError", value: "" }] } },
      "[ERROR]   [SERVER]  ValueError: Unknown error",
    ],
  ])("tail line for %j is unchanged", (event, line) => {
    const result = stripAnsi(
      formatErrorItem({ timestamp: 1_700_000_000, ...event }, serverHeader),
    );
    expect(result).toContain(line);
  });

  test("falls back to Unknown error when no exception or message", () => {
    const event = { timestamp: 1_700_000_000 };
    const result = stripAnsi(formatErrorItem(event, serverHeader));
    expect(result).toContain("Error: Unknown error");
  });

  test("includes stack frame hint for in_app frame", () => {
    const event = {
      timestamp: 1_700_000_000,
      exception: {
        values: [
          {
            type: "Error",
            value: "boom",
            stacktrace: {
              frames: [
                { filename: "node_modules/lib.js", lineno: 10, in_app: false },
                {
                  filename: "src/handler.ts",
                  lineno: 42,
                  colno: 5,
                  function: "handleRequest",
                  in_app: true,
                },
              ],
            },
          },
        ],
      },
    };
    const result = stripAnsi(formatErrorItem(event, serverHeader));
    expect(result).toContain("[src/handler.ts:42:5]");
    expect(result).toContain("[handleRequest]");
  });

  test("prefers in_app frame over last frame", () => {
    const event = {
      timestamp: 1_700_000_000,
      exception: {
        values: [
          {
            type: "Error",
            value: "boom",
            stacktrace: {
              frames: [
                { filename: "src/app.ts", lineno: 10, in_app: true },
                { filename: "node_modules/lib.js", lineno: 99, in_app: false },
              ],
            },
          },
        ],
      },
    };
    const result = stripAnsi(formatErrorItem(event, serverHeader));
    expect(result).toContain("[src/app.ts:10]");
  });

  test("surfaces a short trace ID when present", () => {
    const event = {
      timestamp: 1_700_000_000,
      message: "boom",
      contexts: { trace: { trace_id: "1a2b3c4d5e6f70819a2b3c4d5e6f7081" } },
    };
    const result = stripAnsi(formatErrorItem(event, serverHeader));
    expect(result).toContain("[trace:1a2b3c4d]");
  });

  test("omits the trace token when no trace ID", () => {
    const event = { timestamp: 1_700_000_000, message: "boom" };
    const result = stripAnsi(formatErrorItem(event, serverHeader));
    expect(result).not.toContain("[trace:");
  });
});

describe("formatTransactionItem", () => {
  const browserHeader = { sdk: { name: "sentry.javascript.browser" } };

  test("formats transaction with op", () => {
    const event = {
      timestamp: 1_700_000_001,
      start_timestamp: 1_700_000_000,
      transaction: "GET /api/users",
      contexts: { trace: { op: "http.client", status: "ok" } },
    };
    const result = stripAnsi(formatTransactionItem(event, browserHeader));
    expect(result).toContain("[TRACE]");
    expect(result).toContain("[http.client]");
    expect(result).toContain("GET /api/users");
    expect(result).toContain("[1000ms]");
  });

  test("omits op when default", () => {
    const event = {
      timestamp: 1_700_000_001,
      start_timestamp: 1_700_000_000,
      transaction: "my-txn",
      contexts: { trace: { op: "default" } },
    };
    const result = stripAnsi(formatTransactionItem(event, browserHeader));
    expect(result).not.toContain("[default]");
    expect(result).toContain("my-txn");
  });

  test("shows only the URL path of a server transaction whose op is in its trace context", () => {
    // Older SDKs set the op on `contexts.trace.op` and not as `sentry.op`.
    const event = {
      timestamp: 1_700_000_001,
      start_timestamp: 1_700_000_000,
      transaction: "GET",
      contexts: {
        trace: {
          op: "http.server",
          data: {
            "http.request.method": "GET",
            "url.full": "http://localhost:3107/ok?q=1",
          },
        },
      },
    };
    const result = stripAnsi(formatTransactionItem(event, browserHeader));
    expect(result).toContain("[http.server] GET /ok");
    expect(result).not.toContain("localhost");
  });

  test("keeps a custom transaction name when only its trace context has the op", () => {
    const event = {
      timestamp: 1_700_000_001,
      start_timestamp: 1_700_000_000,
      transaction: "checkout flow",
      contexts: {
        trace: { op: "ui.action", data: { "url.path": "/cart" } },
      },
    };
    const result = stripAnsi(formatTransactionItem(event, browserHeader));
    expect(result).toContain("[ui.action] checkout flow");
  });

  test("shows non-ok status", () => {
    const event = {
      timestamp: 1_700_000_001,
      start_timestamp: 1_700_000_000,
      transaction: "POST /api",
      contexts: { trace: { op: "http.server", status: "internal_error" } },
    };
    const result = stripAnsi(formatTransactionItem(event, browserHeader));
    expect(result).toContain("[internal_error]");
  });

  test("shows span count", () => {
    const event = {
      timestamp: 1_700_000_001,
      start_timestamp: 1_700_000_000,
      transaction: "my-txn",
      contexts: { trace: { op: "http.server" } },
      spans: [{}, {}, {}],
    };
    const result = stripAnsi(formatTransactionItem(event, browserHeader));
    expect(result).toContain("[3 spans]");
  });

  test("uses singular span for count of 1", () => {
    const event = {
      timestamp: 1_700_000_001,
      start_timestamp: 1_700_000_000,
      transaction: "my-txn",
      contexts: { trace: { op: "http.server" } },
      spans: [{}],
    };
    const result = stripAnsi(formatTransactionItem(event, browserHeader));
    expect(result).toContain("[1 span]");
  });

  test("falls back to Transaction when no transaction name", () => {
    const event = {
      timestamp: 1_700_000_001,
      start_timestamp: 1_700_000_000,
      contexts: { trace: {} },
    };
    const result = stripAnsi(formatTransactionItem(event, browserHeader));
    expect(result).toContain("Transaction");
  });

  test("surfaces a short trace ID when present", () => {
    const event = {
      timestamp: 1_700_000_001,
      start_timestamp: 1_700_000_000,
      transaction: "GET /",
      contexts: {
        trace: {
          op: "http.server",
          trace_id: "deadbeefcafebabe0123456789abcdef",
        },
      },
    };
    const result = stripAnsi(formatTransactionItem(event, browserHeader));
    expect(result).toContain("[trace:deadbeef]");
  });

  describe("semantic display from OTel attributes", () => {
    const serverHeader = { sdk: { name: "sentry.python" } };

    test("renders GenAI operation with model from trace data", () => {
      const event = {
        timestamp: 1_700_000_002,
        start_timestamp: 1_700_000_000,
        transaction: "process_user_request",
        contexts: {
          trace: {
            op: "ai.pipeline",
            data: {
              "gen_ai.operation.name": "chat",
              "gen_ai.request.model": "claude-4-sonnet",
              "gen_ai.provider.name": "anthropic",
            },
          },
        },
        spans: [{}, {}, {}, {}, {}],
      };
      const result = stripAnsi(formatTransactionItem(event, serverHeader));
      expect(result).toContain("[gen_ai]");
      expect(result).toContain("chat anthropic/claude-4-sonnet");
      expect(result).toContain("[2000ms]");
      expect(result).toContain("[5 spans]");
    });

    test("renders MCP tool call from trace data", () => {
      const event = {
        timestamp: 1_700_000_001,
        start_timestamp: 1_700_000_000,
        transaction: "mcp-request",
        contexts: {
          trace: {
            op: "http.client",
            data: {
              "mcp.method.name": "tools/call",
              "gen_ai.tool.name": "search_files",
            },
          },
        },
      };
      const result = stripAnsi(formatTransactionItem(event, serverHeader));
      expect(result).toContain("[mcp]");
      expect(result).toContain("tools/call search_files");
    });

    test("renders HTTP with server address from OTel attributes", () => {
      const event = {
        timestamp: 1_700_000_002,
        start_timestamp: 1_700_000_000,
        transaction: "POST",
        contexts: {
          trace: {
            op: "http.client",
            data: {
              "http.request.method": "POST",
              "server.address": "api.anthropic.com",
              "http.response.status_code": "200",
            },
          },
        },
      };
      const result = stripAnsi(formatTransactionItem(event, serverHeader));
      expect(result).toContain("[http.client]");
      expect(result).toContain("POST api.anthropic.com");
      expect(result).toContain("[200]");
    });

    test("renders database query from OTel attributes", () => {
      const event = {
        timestamp: 1_700_000_001,
        start_timestamp: 1_700_000_000,
        transaction: "db-query",
        contexts: {
          trace: {
            op: "db",
            data: {
              "db.system.name": "postgresql",
              "db.query.summary": "SELECT users",
            },
          },
        },
      };
      const result = stripAnsi(formatTransactionItem(event, serverHeader));
      expect(result).toContain("[db]");
      expect(result).toContain("SELECT users");
      expect(result).toContain("[postgresql]");
    });

    test("falls back to transaction name when no semantic attributes", () => {
      const event = {
        timestamp: 1_700_000_001,
        start_timestamp: 1_700_000_000,
        transaction: "GET /api/users",
        contexts: {
          trace: {
            op: "http.server",
            data: {},
          },
        },
      };
      const result = stripAnsi(formatTransactionItem(event, serverHeader));
      expect(result).toContain("[http.server]");
      expect(result).toContain("GET /api/users");
    });

    test("renders GenAI error with error type metadata", () => {
      const event = {
        timestamp: 1_700_000_001,
        start_timestamp: 1_700_000_000,
        transaction: "ai-chat",
        contexts: {
          trace: {
            op: "ai.pipeline",
            data: {
              "gen_ai.operation.name": "chat",
              "gen_ai.request.model": "gpt-4o",
              "error.type": "RateLimitError",
            },
          },
        },
      };
      const result = stripAnsi(formatTransactionItem(event, serverHeader));
      expect(result).toContain("[gen_ai]");
      expect(result).toContain("chat gpt-4o");
      expect(result).toContain("[RateLimitError]");
    });
  });
});

describe("formatSingleLog", () => {
  test("formats log with body", () => {
    const result = stripAnsi(
      formatSingleLog(
        { level: "info", body: "User logged in", timestamp: 1_700_000_000 },
        "[SERVER]  ",
      ),
    );
    expect(result).toContain("[INFO]");
    expect(result).toContain("User logged in");
  });

  test("filters sentry.* attributes", () => {
    const result = stripAnsi(
      formatSingleLog(
        {
          level: "info",
          body: "hello",
          attributes: {
            "sentry.sdk.name": { value: "node" },
            user_id: { value: 42 },
          },
        },
        "[SERVER]  ",
      ),
    );
    expect(result).toContain("[user_id=42]");
    expect(result).not.toContain("sentry.sdk.name");
  });

  test("formats without body", () => {
    const result = stripAnsi(formatSingleLog({ level: "debug" }, "[SERVER]  "));
    expect(result).toContain("[DEBUG]");
  });

  test("defaults level to log when missing", () => {
    const result = stripAnsi(formatSingleLog({}, "[SERVER]  "));
    expect(result).toContain("[LOG]");
  });

  test("renders user attributes in alphabetical order", () => {
    const result = stripAnsi(
      formatSingleLog(
        {
          level: "info",
          body: "hello",
          attributes: {
            zeta: { value: 1 },
            alpha: { value: 2 },
            mid: { value: 3 },
          },
        },
        "[SERVER]  ",
      ),
    );
    const alphaIdx = result.indexOf("[alpha=2]");
    const midIdx = result.indexOf("[mid=3]");
    const zetaIdx = result.indexOf("[zeta=1]");
    expect(alphaIdx).toBeGreaterThan(-1);
    expect(alphaIdx).toBeLessThan(midIdx);
    expect(midIdx).toBeLessThan(zetaIdx);
  });

  test("surfaces trace ID from sentry.trace.trace_id attribute", () => {
    const result = stripAnsi(
      formatSingleLog(
        {
          level: "info",
          body: "hello",
          attributes: {
            "sentry.trace.trace_id": {
              value: "abcdef0123456789abcdef0123456789",
            },
          },
        },
        "[SERVER]  ",
      ),
    );
    expect(result).toContain("[trace:abcdef01]");
    expect(result).not.toContain("sentry.trace.trace_id");
  });
});

describe("formatItem", () => {
  const header = { sdk: { name: "sentry.node" } };

  test("dispatches error type to error formatter", () => {
    const event = { timestamp: 1_700_000_000, message: "boom" };
    const lines = formatItem("error", event, header, "fallback");
    expect(lines).toHaveLength(1);
    expect(stripAnsi(at(lines, 0))).toContain("[ERROR]");
  });

  test("dispatches event type to error formatter", () => {
    const event = { timestamp: 1_700_000_000, message: "boom" };
    const lines = formatItem("event", event, header, "fallback");
    expect(lines).toHaveLength(1);
    expect(stripAnsi(at(lines, 0))).toContain("[ERROR]");
  });

  test("prints nothing for replay recording segments", () => {
    expect(
      formatItem("replay_recording", { data: "H4sI" }, header, "fallback"),
    ).toEqual([]);
  });

  test("dispatches transaction type to transaction formatter", () => {
    const event = {
      timestamp: 1_700_000_001,
      start_timestamp: 1_700_000_000,
      transaction: "GET /",
      contexts: { trace: { op: "http.server" } },
    };
    const lines = formatItem("transaction", event, header, "fallback");
    expect(lines).toHaveLength(1);
    expect(stripAnsi(at(lines, 0))).toContain("[TRACE]");
  });

  test("dispatches log type to log formatter", () => {
    const event = {
      items: [{ level: "info", body: "hello" }],
    };
    const lines = formatItem("log", event, header, "fallback");
    expect(lines).toHaveLength(1);
    expect(stripAnsi(at(lines, 0))).toContain("[INFO]");
  });

  test("falls back for unknown types", () => {
    const lines = formatItem("attachment", {}, header, "attachment");
    expect(lines).toHaveLength(1);
    expect(stripAnsi(at(lines, 0))).toContain("attachment");
  });

  test("falls back for undefined type", () => {
    const lines = formatItem(undefined, {}, header, "unknown");
    expect(lines).toHaveLength(1);
    expect(stripAnsi(at(lines, 0))).toContain("unknown");
  });
});

describe("isItemIncluded", () => {
  test("empty filters includes everything", () => {
    const empty = new Set<FilterValue>();
    expect(isItemIncluded("error", empty)).toBe(true);
    expect(isItemIncluded("transaction", empty)).toBe(true);
    expect(isItemIncluded("log", empty)).toBe(true);
    expect(isItemIncluded("attachment", empty)).toBe(true);
    expect(isItemIncluded(undefined, empty)).toBe(true);
  });

  test("error filter matches error and event types", () => {
    const filters = new Set<FilterValue>(["error"]);
    expect(isItemIncluded("error", filters)).toBe(true);
    expect(isItemIncluded("event", filters)).toBe(true);
    expect(isItemIncluded("transaction", filters)).toBe(false);
    expect(isItemIncluded("log", filters)).toBe(false);
  });

  test("transaction filter matches only transaction", () => {
    const filters = new Set<FilterValue>(["transaction"]);
    expect(isItemIncluded("transaction", filters)).toBe(true);
    expect(isItemIncluded("error", filters)).toBe(false);
  });

  test("log filter matches only log", () => {
    const filters = new Set<FilterValue>(["log"]);
    expect(isItemIncluded("log", filters)).toBe(true);
    expect(isItemIncluded("error", filters)).toBe(false);
  });

  test("non-matching item type excluded with active filters", () => {
    const filters = new Set<FilterValue>(["error"]);
    expect(isItemIncluded("attachment", filters)).toBe(false);
    expect(isItemIncluded(undefined, filters)).toBe(false);
  });

  describe("ai filter", () => {
    const ai = new Set<FilterValue>(["ai"]);

    test("matches transaction with gen_ai attributes on the trace root", () => {
      const payload = {
        contexts: {
          trace: {
            op: "gen_ai.chat",
            data: { "gen_ai.operation.name": "chat" },
          },
        },
      };
      expect(isItemIncluded("transaction", ai, payload)).toBe(true);
    });

    test("matches Vercel AI transaction with gen_ai on a child span", () => {
      // The /api/ai/chat HTTP handler is the transaction root; the GenAI
      // generation lives on a child span, where gen_ai.* attributes are set.
      const payload = {
        transaction: "POST /api/ai/chat",
        contexts: { trace: { op: "http.server" } },
        spans: [
          { op: "http.server", data: { "http.request.method": "POST" } },
          {
            op: "gen_ai.generate_text",
            data: {
              "gen_ai.operation.name": "chat",
              "gen_ai.request.model": "gpt-4o",
            },
          },
        ],
      };
      expect(isItemIncluded("transaction", ai, payload)).toBe(true);
    });

    test("matches transaction with mcp attributes on a child span", () => {
      const payload = {
        contexts: { trace: { op: "http.server" } },
        spans: [{ data: { "mcp.method.name": "tools/call" } }],
      };
      expect(isItemIncluded("transaction", ai, payload)).toBe(true);
    });

    test("matches a child span carrying only gen_ai.request.model", () => {
      // No gen_ai.operation.name/tool/agent key, so inferSemanticOp would not
      // return "gen_ai" — prefix-based detection is required to catch this.
      const payload = {
        contexts: { trace: { op: "http.server" } },
        spans: [{ data: { "gen_ai.request.model": "gpt-4o" } }],
      };
      expect(isItemIncluded("transaction", ai, payload)).toBe(true);
    });

    test("matches a child span carrying only gen_ai.usage.input_tokens", () => {
      const payload = {
        contexts: { trace: { op: "http.server" } },
        spans: [{ data: { "gen_ai.usage.input_tokens": 1234 } }],
      };
      expect(isItemIncluded("transaction", ai, payload)).toBe(true);
    });

    test("matches a trace root carrying only gen_ai.provider.name", () => {
      const payload = {
        contexts: {
          trace: {
            op: "http.server",
            data: { "gen_ai.provider.name": "anthropic" },
          },
        },
      };
      expect(isItemIncluded("transaction", ai, payload)).toBe(true);
    });

    test("excludes a plain HTTP transaction with no AI spans", () => {
      const payload = {
        contexts: { trace: { op: "http.server" } },
        spans: [{ data: { "http.request.method": "GET" } }],
      };
      expect(isItemIncluded("transaction", ai, payload)).toBe(false);
    });

    test("excludes errors and logs", () => {
      expect(isItemIncluded("error", ai, {})).toBe(false);
      expect(isItemIncluded("log", ai, {})).toBe(false);
    });
  });
});

describe("extractTraceId", () => {
  test("returns the lowercase trace ID from contexts.trace", () => {
    const event = {
      contexts: { trace: { trace_id: "ABCDEF0123456789ABCDEF0123456789" } },
    };
    expect(extractTraceId(event)).toBe("abcdef0123456789abcdef0123456789");
  });

  test("returns undefined for a malformed trace ID", () => {
    expect(
      extractTraceId({ contexts: { trace: { trace_id: "nope" } } }),
    ).toBeUndefined();
  });

  test("returns undefined when absent", () => {
    expect(extractTraceId({})).toBeUndefined();
    expect(extractTraceId({ contexts: {} })).toBeUndefined();
  });
});

describe("itemTypeToFilterCategory", () => {
  test("maps error types to error", () => {
    expect(itemTypeToFilterCategory("error")).toBe("error");
    expect(itemTypeToFilterCategory("event")).toBe("error");
  });

  test("maps transaction to transaction", () => {
    expect(itemTypeToFilterCategory("transaction")).toBe("transaction");
  });

  test("maps log to log", () => {
    expect(itemTypeToFilterCategory("log")).toBe("log");
  });

  test("returns undefined for unknown types", () => {
    expect(itemTypeToFilterCategory("attachment")).toBeUndefined();
    expect(itemTypeToFilterCategory("session")).toBeUndefined();
    expect(itemTypeToFilterCategory(undefined)).toBeUndefined();
  });
});

describe("inferSource", () => {
  test("detects mobile SDK (cocoa)", () => {
    const result = stripAnsi(inferSource({ sdk: { name: "sentry.cocoa" } }));
    expect(result).toContain("[MOBILE]");
  });

  test("detects mobile SDK (android)", () => {
    const result = stripAnsi(inferSource({ sdk: { name: "sentry.android" } }));
    expect(result).toContain("[MOBILE]");
  });

  test("detects mobile SDK (react-native)", () => {
    const result = stripAnsi(
      inferSource({ sdk: { name: "sentry.javascript.react-native" } }),
    );
    expect(result).toContain("[MOBILE]");
  });

  test("detects mobile SDK (flutter)", () => {
    const result = stripAnsi(
      inferSource({ sdk: { name: "sentry.dart.flutter" } }),
    );
    expect(result).toContain("[MOBILE]");
  });

  test("detects browser SDK", () => {
    const result = stripAnsi(
      inferSource({ sdk: { name: "sentry.javascript.browser" } }),
    );
    expect(result).toContain("[BROWSER]");
  });

  test("detects server JS SDK (node)", () => {
    const result = stripAnsi(
      inferSource({ sdk: { name: "sentry.javascript.node" } }),
    );
    expect(result).toContain("[SERVER]");
  });

  test("detects server JS SDK (nextjs)", () => {
    const result = stripAnsi(
      inferSource({ sdk: { name: "sentry.javascript.nextjs" } }),
    );
    expect(result).toContain("[SERVER]");
  });

  test("defaults to server for unknown SDK", () => {
    const result = stripAnsi(inferSource({ sdk: { name: "sentry.python" } }));
    expect(result).toContain("[SERVER]");
  });

  test("defaults to server when no SDK", () => {
    const result = stripAnsi(inferSource({}));
    expect(result).toContain("[SERVER]");
  });
});

describe("formatItemRecords", () => {
  const serverHeader = { sdk: { name: "sentry.node" } };
  const browserHeader = { sdk: { name: "sentry.javascript.browser" } };

  test("formats error with exception and stack frame", () => {
    const event = {
      timestamp: 1_700_000_000,
      exception: {
        values: [
          {
            type: "TypeError",
            value: "x is not a function",
            stacktrace: {
              frames: [
                {
                  filename: "src/handler.ts",
                  lineno: 42,
                  colno: 5,
                  function: "handleRequest",
                  in_app: true,
                },
              ],
            },
          },
        ],
      },
    };
    const lines = formatItemRecords("error", event, serverHeader);
    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(at(lines, 0));
    expect(parsed.type).toBe("error");
    expect(parsed.error_type).toBe("TypeError");
    expect(parsed.message).toBe("x is not a function");
    expect(parsed.filename).toBe("src/handler.ts");
    expect(parsed.lineno).toBe(42);
    expect(parsed.colno).toBe(5);
    expect(parsed.function).toBe("handleRequest");
    expect(parsed.source).toBe("server");
  });

  test("formats a sentry-go exception list", () => {
    const parsed = JSON.parse(
      at(
        formatItemRecords("event", goPanicEvent, { sdk: goPanicEvent.sdk }),
        0,
      ),
    );
    expect(parsed).toMatchObject({
      error_type: "*errors.errorString",
      message: "order 7 not found",
      filename: "main.go",
      lineno: 47,
      function: "handleOrder",
    });
  });

  test("adds the versioned observation schema to JSON records", () => {
    const lines = formatItemRecords(
      "error",
      { timestamp: 1_700_000_000, message: "boom" },
      serverHeader,
    );

    expect(JSON.parse(at(lines, 0)).schema_version).toBe(1);
  });

  test("preserves event and envelope identities for agent correlation", () => {
    const lines = formatItemRecords(
      "error",
      {
        event_id: "event-123",
        timestamp: 1_700_000_000,
        message: "boom",
      },
      {
        ...serverHeader,
        // Spotlight stores its internal envelope identity as a UUID object.
        __spotlight_envelope_id: { toString: () => "envelope-123" },
      },
    );

    expect(JSON.parse(at(lines, 0))).toMatchObject({
      event_id: "event-123",
      envelope_id: "envelope-123",
    });
  });

  test("formats a message event without stack frame", () => {
    const event = {
      timestamp: 1_700_000_000,
      message: "Something went wrong",
    };
    const lines = formatItemRecords("error", event, serverHeader);
    const parsed = JSON.parse(at(lines, 0));
    expect(parsed.type).toBe("message");
    expect(parsed.level).toBe("error");
    expect(parsed.error_type).toBeUndefined();
    expect(parsed.message).toBe("Something went wrong");
    expect(parsed.filename).toBeUndefined();
  });

  test("formats event type with an exception as error", () => {
    const event = {
      timestamp: 1_700_000_000,
      exception: { values: [{ type: "TypeError", value: "boom" }] },
    };
    const lines = formatItemRecords("event", event, serverHeader);
    const parsed = JSON.parse(at(lines, 0));
    expect(parsed.type).toBe("error");
  });

  test("includes trace_id for errors and transactions", () => {
    const traceId = "1a2b3c4d5e6f70819a2b3c4d5e6f7081";
    const errorLines = formatItemRecords(
      "error",
      {
        timestamp: 1_700_000_000,
        message: "boom",
        contexts: { trace: { trace_id: traceId } },
      },
      serverHeader,
    );
    expect(JSON.parse(at(errorLines, 0)).trace_id).toBe(traceId);

    const txnLines = formatItemRecords(
      "transaction",
      {
        timestamp: 1_700_000_001,
        start_timestamp: 1_700_000_000,
        transaction: "GET /",
        contexts: { trace: { op: "http.server", trace_id: traceId } },
      },
      serverHeader,
    );
    expect(JSON.parse(at(txnLines, 0)).trace_id).toBe(traceId);
  });

  test("includes trace_id for logs from sentry.trace.trace_id attribute", () => {
    const traceId = "abcdef0123456789abcdef0123456789";
    const lines = formatItemRecords(
      "log",
      {
        items: [
          {
            level: "info",
            body: "hello",
            attributes: {
              "sentry.trace.trace_id": { value: traceId },
            },
          },
        ],
      },
      serverHeader,
    );
    expect(JSON.parse(at(lines, 0)).trace_id).toBe(traceId);
  });

  test("formats transaction with semantic attributes", () => {
    const event = {
      timestamp: 1_700_000_002,
      start_timestamp: 1_700_000_000,
      transaction: "process_request",
      contexts: {
        trace: {
          op: "ai.pipeline",
          data: {
            "gen_ai.operation.name": "chat",
            "gen_ai.request.model": "gpt-4o",
          },
        },
      },
      spans: [{}, {}, {}],
    };
    const lines = formatItemRecords("transaction", event, serverHeader);
    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(at(lines, 0));
    expect(parsed.type).toBe("transaction");
    expect(parsed.op).toBe("gen_ai");
    expect(parsed.label).toBe("chat gpt-4o");
    expect(parsed.duration_ms).toBe(2000);
    expect(parsed.span_count).toBe(3);
    expect(parsed.source).toBe("server");
  });

  test("formats transaction without semantic attributes", () => {
    const event = {
      timestamp: 1_700_000_001,
      start_timestamp: 1_700_000_000,
      transaction: "GET /api/users",
      contexts: { trace: { op: "http.server" } },
    };
    const lines = formatItemRecords("transaction", event, serverHeader);
    const parsed = JSON.parse(at(lines, 0));
    expect(parsed.label).toBe("GET /api/users");
    expect(parsed.op).toBe("http.server");
  });

  test("formats log entries", () => {
    const event = {
      items: [
        {
          level: "info",
          body: "User logged in",
          timestamp: 1_700_000_000,
          attributes: {
            "sentry.sdk.name": { value: "node" },
            user_id: { value: 42 },
          },
        },
        { level: "debug", body: "Cache hit" },
      ],
    };
    const lines = formatItemRecords("log", event, serverHeader);
    expect(lines).toHaveLength(2);

    const first = JSON.parse(at(lines, 0));
    expect(first.type).toBe("log");
    expect(first.level).toBe("info");
    expect(first.message).toBe("User logged in");
    expect(first.attributes).toEqual({ user_id: 42 });
    expect(first.attributes["sentry.sdk.name"]).toBeUndefined();

    const second = JSON.parse(at(lines, 1));
    expect(second.level).toBe("debug");
    expect(second.message).toBe("Cache hit");
  });

  test("returns empty for log with no items", () => {
    const lines = formatItemRecords("log", { items: [] }, serverHeader);
    expect(lines).toHaveLength(0);
  });

  test("formats unknown item types", () => {
    const event = { timestamp: 1_700_000_000 };
    const lines = formatItemRecords("attachment", event, serverHeader);
    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(at(lines, 0));
    expect(parsed.type).toBe("attachment");
  });

  test("strips terminal controls from every JSON observation field", () => {
    const lines = formatItemRecords(
      "attachment\u202e",
      { timestamp: "2026-09-08\u009b", event_id: "event\u202e-123" },
      serverHeader,
    );
    const parsed = JSON.parse(at(lines, 0));

    expect(parsed).toMatchObject({
      type: "attachment",
      event_id: "event-123",
    });
    // Timestamps are emitted as epoch seconds, so an unparseable one is dropped.
    expect(parsed).not.toHaveProperty("timestamp");

    const logLines = formatItemRecords(
      "log",
      {
        items: [
          {
            body: "safe",
            attributes: {
              nested: { value: { child: "unsafe\u202evalue" } },
            },
          },
        ],
      },
      serverHeader,
    );
    expect(JSON.parse(at(logLines, 0)).attributes).toEqual({
      nested: { child: "unsafevalue" },
    });
  });

  test("detects browser source in JSON", () => {
    const event = { timestamp: 1_700_000_000, message: "error" };
    const lines = formatItemRecords("error", event, browserHeader);
    const parsed = JSON.parse(at(lines, 0));
    expect(parsed.source).toBe("browser");
  });

  test("includes grouped attributes only when requested", () => {
    const event = {
      timestamp: 1_700_000_000,
      contexts: { trace: { op: "http.server", data: { "order.id": "42" } } },
    };
    const without = JSON.parse(
      at(formatItemRecords("transaction", event, serverHeader), 0),
    );
    expect(without.attributes).toBeUndefined();
    const withAttrs = JSON.parse(
      at(
        formatItemRecords("transaction", event, serverHeader, {
          showAttributes: true,
        }),
        0,
      ),
    );
    expect(withAttrs.attributes.user).toEqual({ "order.id": "42" });
  });
});

describe("formatItemRecords logfmt", () => {
  const serverHeader = { sdk: { name: "sentry.node" } };

  test("writes the JSON record's fields as key=value pairs", () => {
    const event = {
      event_id: "abc123",
      timestamp: 1_700_000_000,
      exception: {
        values: [
          {
            type: "TypeError",
            value: "x is not a function",
            stacktrace: {
              frames: [
                { filename: "src/handler.ts", lineno: 42, in_app: true },
              ],
            },
          },
        ],
      },
    };
    const [line] = formatItemRecords("error", event, serverHeader, {
      format: "logfmt",
    });
    expect(line).toBe(
      'schema_version=1 event_id=abc123 type=error timestamp=1700000000 level=error error_type=TypeError message="x is not a function" filename=src/handler.ts lineno=42 source=server',
    );
  });

  test("flattens attributes into dotted keys, one line per log", () => {
    const lines = formatItemRecords(
      "log",
      {
        items: [
          {
            timestamp: 1_700_000_001,
            level: "info",
            body: "User logged in",
            attributes: { user_id: { value: 1234, type: "integer" } },
          },
          { timestamp: 1_700_000_002, level: "warn", body: "slow" },
        ],
      },
      serverHeader,
      { format: "logfmt" },
    );
    expect(lines).toEqual([
      'schema_version=1 type=log timestamp=1700000001 level=info message="User logged in" attributes.user_id=1234 source=server',
      "schema_version=1 type=log timestamp=1700000002 level=warn message=slow source=server",
    ]);
  });

  test("quotes and escapes values so a record stays on one line", () => {
    const [line] = formatItemRecords(
      "error",
      {
        timestamp: 1_700_000_000,
        message: 'line one\nkey="spoofed" \\ \u001b[31mred',
      },
      serverHeader,
      { format: "logfmt" },
    );
    expect(line).not.toContain("\n");
    expect(line).not.toContain("\u001b");
    expect(line).toContain(
      String.raw`message="line one\nkey=\"spoofed\" \\ red"`,
    );
  });

  test("replaces characters a key cannot hold", () => {
    const [line] = formatItemRecords(
      "log",
      {
        items: [
          {
            timestamp: 1_700_000_001,
            level: "info",
            body: "hi",
            attributes: { "bad key=x": { value: "v", type: "string" } },
          },
        ],
      },
      serverHeader,
      { format: "logfmt" },
    );
    expect(line).toContain("attributes.bad_key_x=v");
  });
});

describe("formatAttributeTable", () => {
  test("returns no lines when the transaction has no attributes", () => {
    expect(formatAttributeTable({ timestamp: 1 })).toEqual([]);
  });

  test("splits SDK-default attributes from user-custom ones", () => {
    const event = {
      contexts: {
        trace: {
          data: {
            "gen_ai.request.model": "gpt-4",
            "http.method": "POST",
            order_id: "abc",
          },
        },
      },
    };
    const out = formatAttributeTable(event).map(stripAnsi).join("\n");
    expect(out).toContain("user attributes");
    expect(out).toContain("order_id");
    expect(out).toContain("sdk attributes");
    expect(out).toContain("gen_ai.request.model");
    expect(out).toContain("http.method");
    // user group is rendered before the sdk group
    expect(out.indexOf("user attributes")).toBeLessThan(
      out.indexOf("sdk attributes"),
    );
  });

  test("merges child-span attributes with the trace root", () => {
    const event = {
      contexts: { trace: { data: { "service.name": "api" } } },
      spans: [{ data: { "gen_ai.usage.input_tokens": 10, prompt: "hi" } }],
    };
    const out = formatAttributeTable(event).map(stripAnsi).join("\n");
    expect(out).toContain("gen_ai.usage.input_tokens");
    expect(out).toContain("prompt");
  });

  test("sorts keys alphabetically within a group", () => {
    const event = {
      contexts: { trace: { data: { zeta: 1, alpha: 2, mid: 3 } } },
    };
    const out = formatAttributeTable(event).map(stripAnsi).join("\n");
    expect(out.indexOf("alpha")).toBeLessThan(out.indexOf("mid"));
    expect(out.indexOf("mid")).toBeLessThan(out.indexOf("zeta"));
  });

  test("JSON-encodes object-valued attributes", () => {
    const event = {
      contexts: { trace: { data: { meta: { nested: true } } } },
    };
    const out = formatAttributeTable(event).map(stripAnsi).join("\n");
    expect(out).toContain('{"nested":true}');
  });
});

describe("formatItem with attributes", () => {
  const serverHeader = { sdk: { name: "sentry.node" } };

  test("appends the attribute table for transactions when enabled", () => {
    const event = {
      timestamp: 1_700_000_000,
      transaction: "POST /api/ai/chat",
      contexts: { trace: { op: "http.server", data: { tenant: "acme" } } },
    };
    const withoutAttrs = formatItem("transaction", event, serverHeader, "t");
    expect(withoutAttrs).toHaveLength(1);
    const withAttrs = formatItem("transaction", event, serverHeader, "t", {
      showAttributes: true,
    });
    expect(withAttrs.length).toBeGreaterThan(1);
    expect(withAttrs.map(stripAnsi).join("\n")).toContain("tenant");
  });

  test("does not append a table for errors even when enabled", () => {
    const event = { timestamp: 1_700_000_000, message: "boom" };
    const lines = formatItem("error", event, serverHeader, "e", {
      showAttributes: true,
    });
    expect(lines).toHaveLength(1);
  });
});

describe("standalone span support", () => {
  const cfHeader = { sdk: { name: "sentry.javascript.cloudflare" } };

  const aiSpan = {
    trace_id: "a".repeat(32),
    span_id: "b".repeat(16),
    name: "chat anthropic/claude-4-sonnet",
    start_timestamp: 1_700_000_000,
    end_timestamp: 1_700_000_001.2,
    status: "ok",
    attributes: {
      "gen_ai.system": { type: "string", value: "anthropic" },
      "gen_ai.request.model": { type: "string", value: "claude-4-sonnet" },
      "gen_ai.usage.input_tokens": { type: "integer", value: 512 },
      "gen_ai.usage.output_tokens": { type: "integer", value: 128 },
      "sentry.op": { type: "string", value: "gen_ai.chat" },
    },
  };

  const mcpSpan = {
    trace_id: "c".repeat(32),
    span_id: "d".repeat(16),
    name: "tools/call list_files",
    start_timestamp: 1_700_000_000,
    end_timestamp: 1_700_000_000.4,
    status: "ok",
    attributes: {
      "mcp.method.name": { type: "string", value: "tools/call" },
      "mcp.tool.name": { type: "string", value: "list_files" },
      "sentry.op": { type: "string", value: "mcp.server" },
    },
  };

  describe("formatSingleSpan", () => {
    test("formats a gen_ai span with semantic labels", () => {
      const line = stripAnsi(formatSingleSpan(aiSpan, cfHeader));
      expect(line).toContain("[gen_ai");
      expect(line).toContain("claude-4-sonnet");
      expect(line).toContain("[1200ms]");
      expect(line).toContain("[trace:aaaaaaaa]");
      expect(line).toContain("[SERVER]");
    });

    test("formats an MCP span", () => {
      const line = stripAnsi(formatSingleSpan(mcpSpan, cfHeader));
      expect(line).toContain("mcp");
      expect(line).toContain("tools/call");
      expect(line).toContain("[400ms]");
    });

    test("handles missing name gracefully", () => {
      const span = {
        trace_id: "a".repeat(32),
        start_timestamp: 1_700_000_000,
        end_timestamp: 1_700_000_000.5,
        status: "ok",
        attributes: {
          "http.method": { type: "string", value: "GET" },
        },
      };
      const line = stripAnsi(formatSingleSpan(span, cfHeader));
      expect(line).toContain("[TRACE]");
      expect(line).toContain("[SERVER]");
      expect(line).toContain("[500ms]");
    });
  });

  describe("formatSpanItem", () => {
    test("formats each span in the container", () => {
      const payload = { items: [aiSpan, mcpSpan] };
      const lines = formatSpanItem(payload, cfHeader);
      expect(lines).toHaveLength(2);
      expect(stripAnsi(at(lines, 0))).toContain("gen_ai");
      expect(stripAnsi(at(lines, 1))).toContain("mcp");
    });

    test("returns empty for missing items", () => {
      expect(formatSpanItem({}, cfHeader)).toHaveLength(0);
      expect(formatSpanItem({ items: [] }, cfHeader)).toHaveLength(0);
    });
  });

  describe("formatItem routes span type", () => {
    test("routes span items to span formatter", () => {
      const payload = { items: [aiSpan] };
      const lines = formatItem("span", payload, cfHeader, "span");
      expect(lines.length).toBeGreaterThanOrEqual(1);
      expect(stripAnsi(at(lines, 0))).toContain("gen_ai");
    });
  });

  describe("formatItemRecords routes span type", () => {
    test("produces structured JSON for standalone spans", () => {
      const payload = { items: [aiSpan] };
      const lines = formatItemRecords("span", payload, cfHeader);
      expect(lines).toHaveLength(1);
      const parsed = JSON.parse(at(lines, 0));
      expect(parsed.type).toBe("span");
      expect(parsed.trace_id).toBe("a".repeat(32));
      expect(parsed.span_id).toBe("b".repeat(16));
      expect(parsed.op).toBe("gen_ai.chat");
      expect(parsed.duration_ms).toBe(1200);
      expect(parsed.source).toBe("server");
    });
  });

  describe("itemTypeToFilterCategory maps span to transaction", () => {
    test("maps span to transaction category", () => {
      expect(itemTypeToFilterCategory("span")).toBe("transaction");
    });
  });

  describe("isItemIncluded handles standalone spans", () => {
    test("ai filter matches span items with gen_ai attributes", () => {
      const filters = new Set<FilterValue>(["ai"]);
      const payload = { items: [aiSpan] };
      expect(isItemIncluded("span", filters, payload)).toBe(true);
    });

    test("ai filter matches span items with mcp attributes", () => {
      const filters = new Set<FilterValue>(["ai"]);
      const payload = { items: [mcpSpan] };
      expect(isItemIncluded("span", filters, payload)).toBe(true);
    });

    test("ai filter does not match span items without ai attributes", () => {
      const filters = new Set<FilterValue>(["ai"]);
      const plainSpan = {
        ...aiSpan,
        attributes: {
          "http.method": { type: "string", value: "GET" },
        },
      };
      const payload = { items: [plainSpan] };
      expect(isItemIncluded("span", filters, payload)).toBe(false);
    });

    test("transaction filter matches standalone spans", () => {
      const filters = new Set<FilterValue>(["transaction"]);
      const payload = { items: [aiSpan] };
      expect(isItemIncluded("span", filters, payload)).toBe(true);
    });
  });
});

describe("inferSource cloudflare SDK", () => {
  test("detects Cloudflare Workers SDK as server", () => {
    const result = stripAnsi(
      inferSource({ sdk: { name: "sentry.javascript.cloudflare" } }),
    );
    expect(result).toContain("[SERVER]");
  });
});

describe("warn level coloring", () => {
  test("warn level gets the same [WARNING] label as events", () => {
    const log = {
      level: "warn",
      body: "Rate limit approaching",
      timestamp: 1_700_000_000,
    };
    const result = formatSingleLog(log, "[SERVER]  ");
    expect(stripAnsi(result)).toContain("[WARNING]");
  });
});

describe("sentry-python ISO 8601 timestamps", () => {
  // sentry-python sends transaction and span timestamps as ISO 8601 strings,
  // while JavaScript SDKs send epoch seconds.
  const pythonHeader = {
    event_id: "4f0b0d6c2e9a4f5b8d3e1c7a6b5f4e3d",
    sdk: { name: "sentry.python.flask", version: "2.75.0" },
  };
  const pythonTransaction = {
    event_id: "4f0b0d6c2e9a4f5b8d3e1c7a6b5f4e3d",
    type: "transaction",
    platform: "python",
    transaction: "/sync-error",
    transaction_info: { source: "url" },
    start_timestamp: "2026-11-17T20:25:06.425134Z",
    timestamp: "2026-11-17T20:25:06.497301Z",
    contexts: {
      trace: {
        trace_id: "8b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e",
        span_id: "a1b2c3d4e5f60718",
        op: "http.server",
        status: "internal_error",
        origin: "auto.http.flask",
      },
    },
    spans: [
      {
        trace_id: "8b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e",
        span_id: "b2c3d4e5f6071829",
        parent_span_id: "a1b2c3d4e5f60718",
        same_process_as_parent: true,
        op: "db",
        description: "SELECT 1",
        origin: "auto.db.sqlalchemy",
        start_timestamp: "2026-11-17T20:25:06.430001Z",
        timestamp: "2026-11-17T20:25:06.430412Z",
      },
    ],
    sdk: { name: "sentry.python.flask", version: "2.75.0" },
  };

  test("parses epoch seconds, numeric strings, and ISO strings", () => {
    expect(parseEventTimestamp(1_700_000_000.5)).toBe(1_700_000_000.5);
    expect(parseEventTimestamp("1700000000.5")).toBe(1_700_000_000.5);
    expect(parseEventTimestamp("2026-11-17T20:25:06.425134Z")).toBeCloseTo(
      Date.UTC(2026, 10, 17, 20, 25, 6) / 1000 + 0.425_134,
      6,
    );
    for (const invalid of [
      undefined,
      null,
      "",
      "soon",
      "0x10",
      " 12 ",
      Number.NaN,
      {},
    ]) {
      expect(parseEventTimestamp(invalid)).toBeUndefined();
    }
  });

  test("reads ISO strings without a timezone as UTC, like Relay", () => {
    const previous = process.env["TZ"];
    process.env["TZ"] = "Asia/Kolkata";
    try {
      const utc = Date.UTC(2026, 10, 17, 20, 25, 6) / 1000 + 0.425_134;
      expect(parseEventTimestamp("2026-11-17T20:25:06.425134")).toBeCloseTo(
        utc,
        6,
      );
      expect(parseEventTimestamp("2026-11-17 20:25:06.425134")).toBeCloseTo(
        utc,
        6,
      );
      expect(
        parseEventTimestamp("2026-11-17T20:25:06.425134+05:30"),
      ).toBeCloseTo(utc - 5.5 * 3600, 6);
    } finally {
      if (previous === undefined) delete process.env["TZ"];
      else process.env["TZ"] = previous;
    }
  });

  test("shows the transaction duration in the tail line", () => {
    const line = stripAnsi(
      formatTransactionItem(pythonTransaction, pythonHeader),
    );
    expect(line).toContain("[http.server] /sync-error [72ms] [internal_error]");
    expect(line).not.toContain("NaN");
  });

  test("reports duration and epoch timestamps in JSON output", () => {
    const parsed = JSON.parse(
      formatItemRecords("transaction", pythonTransaction, pythonHeader)[0]!,
    );
    expect(parsed.duration_ms).toBe(72);
    expect(parsed.timestamp).toBeCloseTo(
      Date.UTC(2026, 10, 17, 20, 25, 6) / 1000 + 0.497_301,
      6,
    );
  });

  test("reports error timestamps in JSON output as epoch seconds", () => {
    const parsed = JSON.parse(
      formatItemRecords(
        "event",
        { timestamp: "2026-11-17T20:25:06.497301Z", message: "boom" },
        pythonHeader,
      )[0]!,
    );
    expect(parsed.timestamp).toBeCloseTo(
      Date.UTC(2026, 10, 17, 20, 25, 6) / 1000 + 0.497_301,
      6,
    );
  });
});

test("an event item that is not JSON never shows as an error", () => {
  const container = createReceiverEnvelope({
    body: Buffer.from('{}\n{"type":"event"}\nnot-json\n'),
  });
  const parsed = container.getParsedEnvelope();
  if (!parsed) throw new Error("expected the envelope to decode");
  const [line] = formatEnvelopeLines(container, new Set());
  expect(stripAnsi(line ?? "")).not.toMatch(/ERROR|Unknown error/);
  expect(stripAnsi(line ?? "")).toContain("[INVALID]");
  const [json] = formatEnvelopeRecords(container, new Set());
  expect(JSON.parse(json ?? "{}")).toMatchObject({ type: "invalid" });
  expect(summarizeEnvelope(parsed)).toMatchObject({ type: "invalid" });
  // The tail keeps it under -f error.
  expect(formatEnvelopeLines(container, new Set(["error"]))).toHaveLength(1);
});

test("an envelope with a cut-off item says it could not be decoded", () => {
  const container = createReceiverEnvelope({
    body: Buffer.from('{}\n{"type":"attachment","length":10}\nshort'),
  });
  const [line] = formatEnvelopeLines(container, new Set());
  expect(stripAnsi(line ?? "")).toMatch(
    /\[INVALID\] +envelope could not be decoded: an item is cut off or malformed$/,
  );
});

describe("envelopeHasTelemetry", () => {
  const envelope = (...items: [string, unknown][]) => ({
    getParsedEnvelope: () => ({
      envelope: [{}, items.map(([type, payload]) => [{ type }, payload])] as [
        Record<string, unknown>,
        [{ type?: string }, unknown][],
      ],
    }),
  });
  const emptyLogBatch: [string, unknown] = ["log", { items: [] }];

  test.each<{
    items: [string, unknown][];
    filters: FilterValue[];
    counts: boolean;
  }>([
    { items: [["session", {}]], filters: [], counts: false },
    { items: [["sessions", {}]], filters: [], counts: false },
    { items: [["client_report", {}]], filters: [], counts: false },
    {
      items: [
        ["session", {}],
        ["client_report", {}],
      ],
      filters: [],
      counts: false,
    },
    { items: [["event", {}]], filters: [], counts: true },
    { items: [["check_in", {}]], filters: [], counts: true },
    { items: [["feedback", {}]], filters: [], counts: true },
    { items: [["trace_metric", {}]], filters: [], counts: true },
    { items: [["profile_chunk", {}]], filters: [], counts: true },
    {
      items: [
        ["session", {}],
        ["transaction", {}],
      ],
      filters: [],
      counts: true,
    },
    { items: [emptyLogBatch], filters: [], counts: true },
    { items: [emptyLogBatch], filters: ["log"], counts: true },
    { items: [emptyLogBatch], filters: ["error"], counts: false },
    { items: [["transaction", {}]], filters: ["error"], counts: false },
    { items: [["session", {}]], filters: ["error"], counts: false },
    { items: [["event", {}]], filters: ["error"], counts: true },
    { items: [["check_in", {}]], filters: ["transaction"], counts: false },
    { items: [["span", {}]], filters: ["transaction"], counts: true },
    { items: [["transaction", {}]], filters: ["ai"], counts: false },
  ])(
    "$items with filters $filters counts: $counts",
    ({ items, filters, counts }) => {
      expect(envelopeHasTelemetry(envelope(...items), new Set(filters))).toBe(
        counts,
      );
    },
  );

  test("an unparseable envelope does not count", () => {
    expect(
      envelopeHasTelemetry({ getParsedEnvelope: () => null }, new Set()),
    ).toBe(false);
  });
});

describe("formatLocalControlResult", () => {
  function viewerLink(output: string): URL {
    const link = output.match(/View events at (\S+)/)?.[1];
    expect(link).toBeTruthy();
    return new URL(link!);
  }

  test("a session summary links the viewer to that session without its capability", () => {
    const data = {
      id: "session-1",
      streamUrl:
        "http://127.0.0.1:9012/_local/v1/sessions/session-1/stream?cap=stream-secret",
    };
    const output = formatLocalControlResult(data);
    const url = viewerLink(output);
    expect(url.searchParams.get("url")).toBe("http://127.0.0.1:9012/stream");
    expect(url.searchParams.get("session")).toBe("session-1");
    expect(url.toString()).not.toContain("stream-secret");
    expect(JSON.parse(output.split("\n\nView events at")[0]!)).toEqual(data);
  });

  test("a daemon summary links the viewer to the plain receiver", () => {
    const url = viewerLink(
      formatLocalControlResult({ daemon: { host: "127.0.0.1", port: 9012 } }),
    );
    expect(url.searchParams.get("url")).toBe("http://127.0.0.1:9012/stream");
    expect(url.searchParams.has("session")).toBe(false);
  });
});
