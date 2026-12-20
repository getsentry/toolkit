import { describe, expect, test } from "vitest";
import { formatLocalTraceView } from "../../../src/lib/formatters/local-trace.js";
import { stripAnsi } from "../../../src/lib/formatters/plain-detect.js";

describe("formatLocalTraceView", () => {
  test("draws the span tree with failed spans, errors, and logs in place", () => {
    const output = stripAnsi(
      formatLocalTraceView({
        traceId: "0123456789abcdef0123456789abcdef",
        root: "POST /v1/threads",
        rootOp: "http.server",
        durationMs: 6200,
        spanCount: 2,
        failedSpanCount: 1,
        errorCount: 1,
        logCount: 1,
        spans: [
          {
            span_id: "a000000000000001",
            op: "http.server",
            description: "POST /v1/threads",
            start_timestamp: 100,
            end_timestamp: 106.2,
            children: [
              {
                span_id: "a000000000000002",
                op: "subprocess",
                description: "git fetch",
                status: "internal_error",
                start_timestamp: 100.01,
                end_timestamp: 106.03,
                children: [],
                errors: [
                  {
                    eventId: "e1",
                    level: "error",
                    title: "GitError: exit code 128",
                    timestamp: 106.03,
                  },
                ],
              },
            ],
            logs: [
              { level: "warn", body: "using stale refs", timestamp: 106.1 },
            ],
          },
        ],
        errors: [],
        logs: [],
      }),
    );
    expect(output).toContain("2 spans, 1 failed");
    const tree = output.slice(output.indexOf("Span Tree"));
    expect(tree.split("\n").slice(2)).toEqual([
      "└─ http.server — POST /v1/threads  (6.20s)  a000000000000001",
      "   ├─ subprocess — git fetch  (6.02s)  ✗ internal_error  a000000000000002",
      "   │  └─ ! error — GitError: exit code 128  e1",
      "   └─ log warn — using stale refs",
    ]);
  });
});
