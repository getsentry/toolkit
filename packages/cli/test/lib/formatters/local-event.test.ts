import { describe, expect, test } from "vitest";
import { formatLocalEventView } from "../../../src/lib/formatters/local-event.js";
import { stripAnsi } from "../../../src/lib/formatters/plain-detect.js";

/** `local event view` data for one envelope with these items. */
function view(
  summary: Record<string, unknown>,
  items: [Record<string, unknown>, Record<string, unknown>][],
): Record<string, unknown> {
  return {
    eventId: "0123456789abcdef0123456789abcdef",
    envelopeId: "env-1",
    itemTypes: items.map(([header]) => header["type"]),
    receivedAt: "2026-01-02T03:04:05.000Z",
    ...summary,
    envelope: [{ event_id: "0123456789abcdef0123456789abcdef" }, items],
  };
}

describe("formatLocalEventView", () => {
  test("draws an error like the hosted event view, with the full stack trace", () => {
    const output = stripAnsi(
      formatLocalEventView(
        view({ type: "error", title: "CheckoutError: could not price cart" }, [
          [
            { type: "event" },
            {
              platform: "python",
              release: "web@1.2.3",
              sdk: { name: "sentry.python", version: "2.40.0" },
              tags: { route: "/checkout" },
              request: { url: "http://localhost/checkout", method: "POST" },
              contexts: {
                trace: { trace_id: "aaaaaaaabbbbbbbbccccccccdddddddd" },
              },
              breadcrumbs: {
                values: [{ timestamp: 1767323045, message: "loading cart" }],
              },
              exception: {
                values: [
                  {
                    type: "CheckoutError",
                    value: "could not price cart",
                    mechanism: { type: "django", handled: false },
                    stacktrace: {
                      frames: [
                        {
                          filename: "django/base.py",
                          function: "get_response",
                        },
                        {
                          filename: "app/views.py",
                          function: "checkout",
                          lineno: 51,
                          colno: 4,
                          in_app: true,
                          pre_context: ["def checkout(request):"],
                          context_line: "    total = price(cart)",
                          post_context: ["    return total"],
                        },
                      ],
                    },
                  },
                ],
              },
            },
          ],
        ]),
      ),
    );
    expect(output).toContain(
      "CheckoutError: could not price cart (0123456789abcdef0123456789abcdef)",
    );
    expect(output).toContain("aaaaaaaabbbbbbbbccccccccdddddddd");
    expect(output).toContain("sentry.python 2.40.0");
    expect(output).toContain("POST http://localhost/checkout");
    expect(output).toContain("mechanism: django (unhandled)");
    // Innermost frame first, with its source lines numbered from `lineno`.
    expect(
      output.indexOf("at checkout (app/views.py:51:4) [in-app]"),
    ).toBeLessThan(output.indexOf("at get_response (django/base.py)"));
    expect(output).toMatch(/50 \| def checkout\(request\):/);
    expect(output).toMatch(/> 51 \| {5}total = price\(cart\)/);
    expect(output).toContain("loading cart");
    expect(output).toContain("/checkout");
    // The error's own item isn't drawn a second time as a tail line.
    expect(output).not.toContain("─── Items ───");
  });

  test("lists every log of a log batch, not only the most severe", () => {
    const output = stripAnsi(
      formatLocalEventView(
        view(
          { type: "log", level: "error", title: "lookup failed", count: 2 },
          [
            [
              { type: "log", item_count: 2 },
              {
                items: [
                  { timestamp: 1767323045, level: "info", body: "started" },
                  {
                    timestamp: 1767323046,
                    level: "error",
                    body: "lookup failed",
                  },
                ],
              },
            ],
          ],
        ),
      ),
    );
    expect(output).toContain("Event 0123456789abcdef0123456789abcdef");
    expect(output).toContain("log (2)");
    expect(output).toContain("─── Items ───");
    expect(output).toMatch(/\[INFO\].*started/);
    expect(output).toMatch(/\[ERROR\].*lookup failed/);
  });

  test("shows the summary of an envelope it can't decode", () => {
    const output = stripAnsi(
      formatLocalEventView({ eventId: "abc", type: "client_report" }),
    );
    expect(output).toContain("Event abc");
    expect(output).toContain("client_report");
  });
});
