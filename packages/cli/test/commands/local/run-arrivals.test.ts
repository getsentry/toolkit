import { describe, expect, test } from "vitest";
import { CAPTURED_OUTPUT_SDK_NAME } from "../../../src/commands/local/output-capture.js";
import {
  createArrivalTracker,
  likelyDsnOnly,
  nothingArrivedNotice,
} from "../../../src/commands/local/run-arrivals.js";

/** A uuidv7 envelope ID the receiver would give an envelope at `ms`. */
function idAt(ms: number): string {
  const hex = ms.toString(16).padStart(12, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8)}-7000-8000-000000000000`;
}

const START = 1_700_000_000_000;

describe("createArrivalTracker", () => {
  test("counts telemetry that arrives after the run starts", () => {
    const arrivals = createArrivalTracker(START);
    arrivals.add([
      { __spotlight_envelope_id: idAt(START - 1) },
      [[{ type: "event" }, {}]],
    ]);
    expect(arrivals.telemetry).toBe(false);
    arrivals.add([
      { __spotlight_envelope_id: idAt(START + 1) },
      [[{ type: "log" }, {}]],
    ]);
    expect(arrivals.telemetry).toBe(true);
  });

  test("skips captured output and keeps housekeeping apart", () => {
    const arrivals = createArrivalTracker(START);
    arrivals.add([
      { sdk: { name: CAPTURED_OUTPUT_SDK_NAME } },
      [[{ type: "log" }, {}]],
    ]);
    arrivals.add([
      {},
      [
        [{ type: "session" }, {}],
        [{ type: "client_report" }, {}],
      ],
    ]);
    expect(arrivals.telemetry).toBe(false);
    expect([...arrivals.housekeeping]).toEqual(["session", "client_report"]);
  });
});

describe("nothingArrivedNotice", () => {
  const base = {
    housekeeping: new Set<string>(),
    needsDsn: true,
    worker: false,
    userDsn: false,
    session: undefined,
    url: "http://127.0.0.1:41234",
    pinPort: 8970,
    workerHint: "A Worker sends nothing until it handles a request.",
    agent: false,
  };

  test("says the SDK connected when only housekeeping arrived", () => {
    expect(
      nothingArrivedNotice({ ...base, housekeeping: new Set(["session"]) }),
    ).toBe(
      "The SDK connected but sent only session: no errors, traces, or logs reached Sentry Local.\nDocs: https://cli.sentry.dev/commands/local/",
    );
  });

  test("names a DSN on the port to pin for a run without a session", () => {
    expect(nothingArrivedNotice(base)).toContain(
      "Set SENTRY_DSN=http://key@127.0.0.1:8970/0 and run with --port 8970, or use --session",
    );
  });

  test("says to create the session first, quoting a label with spaces", () => {
    const notice = nothingArrivedNotice({ ...base, session: "my app" });
    expect(notice).toContain("local session create 'my app'");
    expect(notice).toContain("local run --session 'my app'");
  });

  test("says where the events go when SENTRY_DSN is already set", () => {
    expect(nothingArrivedNotice({ ...base, userDsn: true })).toContain(
      "SENTRY_DSN is set",
    );
  });

  test("asks an app with Spotlight support to check its SDK", () => {
    expect(nothingArrivedNotice({ ...base, needsDsn: false })).toBe(
      "Nothing reached Sentry Local from this run. Check that the app starts the Sentry SDK; a server sends nothing until it handles a request.\nDocs: https://cli.sentry.dev/commands/local/",
    );
  });

  test("gives a coding agent commands to run next", () => {
    const lines = nothingArrivedNotice({
      ...base,
      agent: true,
      session: "my app",
    }).split("\n");
    expect(lines).toHaveLength(4);
    expect(lines[1]).toContain("help local run");
    expect(lines[2]).toContain("local event list 'my app' --json");
    expect(lines[3]).toBe("Docs: https://cli.sentry.dev/commands/local/");
  });

  test("leaves out the session command when the run has no session", () => {
    const notice = nothingArrivedNotice({ ...base, agent: true });
    expect(notice).toContain("help local run");
    expect(notice).not.toContain("local event list");
  });

  test("tells a Worker to handle a request", () => {
    expect(nothingArrivedNotice({ ...base, worker: true })).toContain(
      "A Worker sends nothing until it handles a request.",
    );
  });
});

describe("likelyDsnOnly", () => {
  test.each([
    [["./target/debug/api"], true],
    [["/usr/local/bin/api"], true],
    [["cargo", "run"], true],
    [["go", "run", "."], true],
    [["./server.js"], false],
    [["node", "app.js"], false],
    [["/usr/local/bin/node", "-e", "1"], false],
    [["C:\\Python312\\python.exe", "app.py"], false],
    // Ruby reads SENTRY_SPOTLIGHT on its own.
    [["ruby", "bin/rails", "server"], false],
    [["bundle", "exec", "rackup"], false],
  ] as const)("%j → %s", (argv, expected) => {
    expect(likelyDsnOnly(argv)).toBe(expected);
  });
});
