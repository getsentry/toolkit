import { afterEach, describe, expect, test, vi } from "vitest";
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

  describe("with data an SDK can send but Relay would normalize", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    /** An error event with this payload merged in. */
    const odd = (payload: Record<string, unknown>) =>
      view({ type: "error", title: "Boom" }, [
        [{ type: "event" }, { exception: [{ type: "Boom" }], ...payload }],
      ]);

    test.each(["0", "1"])(
      "draws odd field types instead of throwing (SENTRY_PLAIN_OUTPUT=%s)",
      (plain) => {
        vi.stubEnv("SENTRY_PLAIN_OUTPUT", plain);
        const output = stripAnsi(
          formatLocalEventView(
            odd({
              breadcrumbs: [
                { message: 42, category: 5, level: { x: 1 } },
                { message: { nested: true } },
              ],
              request: {
                url: "http://localhost/",
                headers: [[1, "a"], [2], 3, ["User-Agent", "curl/8"]],
              },
              contexts: { trace: { trace_id: 12_345 }, os: "linux" },
              tags: [
                ["route", "/x"],
                ["count", 3],
              ],
              exception: [
                {
                  type: "Boom",
                  value: 42,
                  mechanism: "generic",
                  stacktrace: {
                    frames: [
                      {
                        filename: "a.py",
                        lineno: 1,
                        pre_context: ["x", "y"],
                        context_line: "z",
                      },
                      { filename: "b.py", lineno: 1.5 },
                    ],
                  },
                },
              ],
            }),
          ),
        );
        expect(output).toContain("Boom: 42");
        expect(output).toContain("curl/8");
        expect(output).toContain("12345");
        expect(output).toMatch(/route.*\/x/);
        expect(output).toContain("42");
        expect(output).not.toContain("a.py:1.5");
        expect(output).not.toContain("[object Object]");
      },
    );

    test("also handles a request with headers in an unknown shape", () => {
      for (const headers of [{ "User-Agent": null }, [1, 2], "x"]) {
        // The request shows only in the full view, not the fallback summary.
        expect(
          stripAnsi(
            formatLocalEventView(
              odd({ request: { url: "http://localhost/", headers } }),
            ),
          ),
        ).toContain("GET http://localhost/");
      }
    });

    test.each(["0", "1"])(
      "sends no escape sequences or bidi overrides to the terminal (SENTRY_PLAIN_OUTPUT=%s)",
      (plain) => {
        vi.stubEnv("SENTRY_PLAIN_OUTPUT", plain);
        const hostile = "\u001b]52;c;aGk=\u0007\u001b[2J\u202eevil";
        const output = formatLocalEventView(
          odd({
            release: hostile,
            tags: { [hostile]: hostile },
            user: { email: hostile },
            request: { url: `http://localhost/${hostile}` },
            breadcrumbs: [{ message: hostile }],
            exception: [
              {
                type: "Boom",
                value: hostile,
                stacktrace: {
                  frames: [
                    {
                      filename: hostile,
                      lineno: 3,
                      context_line: hostile,
                      vars: { [hostile]: hostile },
                    },
                  ],
                },
              },
            ],
          }),
        );
        expect(output).not.toContain("\u001b]52");
        expect(output).not.toContain("\u001b[2J");
        expect(output).not.toContain("\u202e");
        expect(output).not.toContain("\u0007");
      },
    );

    test("shows a log item it can't read by its type", () => {
      const output = stripAnsi(
        formatLocalEventView(
          view({ type: "log", title: "x" }, [
            [{ type: "log" }, { items: "x" }],
          ]),
        ),
      );
      expect(output).toContain("• log");
    });
  });

  test("shows a message event's whole text and the stack of its thread", () => {
    const long = `${"price lookup failed ".repeat(20)}\nsecond line`;
    const output = stripAnsi(
      formatLocalEventView(
        view({ type: "message", title: long.slice(0, 200) }, [
          [
            { type: "event" },
            {
              logentry: { formatted: long },
              threads: {
                values: [
                  {
                    stacktrace: {
                      frames: [{ filename: "app/jobs.py", function: "run" }],
                    },
                  },
                ],
              },
            },
          ],
        ]),
      ),
    );
    expect(output).toContain("second line");
    expect(output).toContain("app/jobs.py");
    expect(output).toContain("run");
  });

  test("shows items without a time of their own by type only", () => {
    const output = stripAnsi(
      formatLocalEventView(
        view({ type: "error", title: "Boom" }, [
          [{ type: "event" }, { exception: [{ type: "Boom" }] }],
          [{ type: "attachment" }, {}],
        ]),
      ),
    );
    expect(output).toMatch(/^• attachment$/m);
  });
});
