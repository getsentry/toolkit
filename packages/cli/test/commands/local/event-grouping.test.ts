/**
 * Which error events Sentry Local puts in one issue. The events are Sentry's
 * own grouping inputs (`tests/sentry/grouping/grouping_inputs` in
 * getsentry/sentry), cut to the fields and frames that grouping reads.
 */

import { describe, expect, test } from "vitest";
import { groupingKey } from "../../../src/commands/local/event-grouping.js";
import fixtures from "../../fixtures/local-grouping-events.json" with { type: "json" };

type Payload = Record<string, unknown>;

/** A fixture with every match of `from` in its JSON replaced. */
function variant(
  name: keyof typeof fixtures,
  ...changes: [from: RegExp, to: string][]
): Payload {
  const original = JSON.stringify(fixtures[name]);
  const changed = changes.reduce(
    (json, [from, to]) => json.replace(from, to),
    original,
  );
  expect(changes.length === 0 || changed !== original).toBe(true);
  return JSON.parse(changed) as Payload;
}

const message = (text: string): Payload => ({ message: text });

describe("groupingKey", () => {
  test.each<[string, Payload, Payload]>([
    [
      "JavaScript: other lines",
      variant("javascript-xbrowser-chrome"),
      variant("javascript-xbrowser-chrome", [/"lineno":\d+/g, '"lineno":7']),
    ],
    [
      "JavaScript: another dev server, cache buster, and build",
      variant("javascript-xbrowser-chrome", [
        /\/tmp\/test.html/g,
        "http://localhost:5173/src/App-5788ef38.tsx?t=1700000000",
      ]),
      variant("javascript-xbrowser-chrome", [
        /\/tmp\/test.html/g,
        "http://127.0.0.1:3000/src/App-0a11b2c3.tsx?t=1800000000",
      ]),
    ],
    [
      "Python: other lines, message, and library frames",
      variant("python-http-error"),
      variant(
        "python-http-error",
        [/"lineno":\d+/g, '"lineno":7'],
        [/429 Client Error/, "503 Server Error"],
        [/raise_for_status/, "check_status"],
      ),
    ],
    [
      "Java: another port and generated class",
      variant("java-chained", [/"main"/, '"main$$Lambda$14/0x00007f1c"']),
      variant(
        "java-chained",
        [/"main"/, '"main$$Lambda$27/0x00007fff"'],
        [/8080/g, "9090"],
      ),
    ],
    [
      "a recursive call of another depth",
      variant("python-http-error"),
      variant("python-http-error", [
        /({"module":"sentry\.integrations[^}]*},)/,
        "$1$1$1",
      ]),
    ],
    [
      "no stack: numbers in the text",
      variant("javascript-message-parameterization"),
      variant("javascript-message-parameterization", [
        /1, 2, 3/,
        "40, 5.5, 600",
      ]),
    ],
    [
      "text with IDs, addresses, dates, and units",
      message(
        "user a@example.com 7f3c1b2a-1111-4222-8333-444455556666 at 0xdeadbeef took 12ms on 2026-01-02T03:04:05Z via https://a.example/x?y=1",
      ),
      message(
        "user b@example.org 00000000-aaaa-4bbb-8ccc-ddddeeeeffff at 0x7ffe took 3400ms on 2025-11-12T13:14:15.678Z via http://localhost:8080/",
      ),
    ],
    [
      "a template with other parameters",
      { logentry: { message: "%s failed", params: ["a"], formatted: "a" } },
      { logentry: { message: "%s failed", params: ["b"], formatted: "b" } },
    ],
    [
      "one fingerprint on different errors",
      { ...variant("python-http-error"), fingerprint: ["checkout"] },
      { ...variant("java-chained"), fingerprint: ["checkout"] },
    ],
  ])("merges %s", (_name, a, b) => {
    expect(groupingKey(a)).toBe(groupingKey(b));
  });

  test.each<[string, Payload, Payload]>([
    [
      "JavaScript: another function",
      variant("javascript-xbrowser-chrome"),
      variant("javascript-xbrowser-chrome", [/callAnotherThing/, "callMe"]),
    ],
    [
      "JavaScript: another module",
      variant("minified-javascript"),
      variant("minified-javascript", [/sentry\/dist\/\w+/g, "shop/cart"]),
    ],
    [
      "Python: another exception type in the same place",
      variant("python-http-error"),
      variant("python-http-error", [/HTTPError/, "Timeout"]),
    ],
    [
      "Python: another in-app caller",
      variant("python-http-error"),
      variant("python-http-error", [/"send_notification"(?=,"lineno)/, '"x"']),
    ],
    [
      "Java: another cause in the chain",
      variant("java-chained"),
      variant("java-chained", [/BindException/, "ConnectException"]),
    ],
    [
      "no stack: other words",
      variant("javascript-message-parameterization"),
      variant("javascript-message-parameterization", [/testing/, "trying"]),
    ],
    [
      "words that only look like hex",
      message("job deadbeef failed"),
      message("job facade failed"),
    ],
    [
      "the default grouping with another string",
      variant("hybrid-fingerprint-base"),
      variant("hybrid-fingerprint-base", [/dogs/, "cats"]),
    ],
    [
      "the default grouping of different errors with the same string",
      variant("hybrid-fingerprint-base"),
      variant("hybrid-fingerprint-base", [/FailedToFetchError"/, 'Other"']),
    ],
    [
      "a message and an error with the same text",
      message("bad"),
      { exception: { values: [{ type: "Error", value: "bad" }] } },
    ],
  ])("keeps apart %s", (_name, a, b) => {
    expect(groupingKey(a)).not.toBe(groupingKey(b));
  });

  test("treats an explicit default fingerprint as none", () => {
    const event = variant("python-http-error");
    expect(groupingKey({ ...event, fingerprint: ["{{ default }}"] })).toBe(
      groupingKey(event),
    );
    expect(groupingKey({ ...event, fingerprint: ["{{default}}"] })).toBe(
      groupingKey(event),
    );
  });

  test("gives a payload it can't read a key", () => {
    for (const payload of [
      {},
      { exception: { values: [null, { type: 3, stacktrace: "x" }] } },
      { fingerprint: "x", exception: [{ type: "E", value: { a: 1 } }] },
    ]) {
      expect(groupingKey(payload)).toBeTypeOf("string");
    }
  });
});
