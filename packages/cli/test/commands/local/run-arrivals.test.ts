import { describe, expect, test } from "vitest";
import { CAPTURED_OUTPUT_SDK_NAME } from "../../../src/commands/local/output-capture.js";
import {
  createArrivalTracker,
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
    worker: false,
    dsnBlockedBy: undefined,
    session: undefined,
    workerHint: "A Worker sends nothing until it handles a request.",
    agent: false,
  };

  test("says the SDK connected when only housekeeping arrived", () => {
    expect(
      nothingArrivedNotice({ ...base, housekeeping: new Set(["session"]) }),
    ).toBe(
      "Nothing to catch this time; maybe your app forgot to throw.\nThe SDK connected but sent only session: no errors, traces, or logs reached Sentry Local.\nDocs: https://cli.sentry.dev/commands/local/",
    );
  });

  test("names the variable that kept the run from setting a DSN", () => {
    expect(
      nothingArrivedNotice({ ...base, dsnBlockedBy: "SENTRY_DSN" }),
    ).toContain(
      "SENTRY_DSN is set, so this run doesn't point SENTRY_DSN at Sentry Local.",
    );
  });

  test("starts a person's notice with a light line, then says nothing came", () => {
    const lines = nothingArrivedNotice(base).split("\n");
    expect(lines).toEqual([
      "Nothing to catch this time; maybe your app forgot to throw.",
      "We didn't receive any events from this run. Check that the app starts the Sentry SDK; a server sends nothing until it handles a request. SDKs that ignore SENTRY_SPOTLIGHT, such as Go and Rust, send here only when the code sets no DSN.",
      "Docs: https://cli.sentry.dev/commands/local/",
    ]);
  });

  test("gives a coding agent numbered steps to start receiving events", () => {
    const lines = nothingArrivedNotice({
      ...base,
      agent: true,
    }).split("\n");
    expect(lines[1]).toBe("To debug it and start receiving events:");
    expect(lines[2]).toMatch(/^1\. Check that the app calls Sentry\.init/);
    expect(lines[3]).toMatch(/^2\. Make the app send something/);
    expect(lines[4]).toMatch(/^3\. Run it again with --verify/);
    expect(lines[5]).toMatch(/^4\. .*help local run/);
    expect(lines.at(-1)).toBe("Docs: https://cli.sentry.dev/commands/local/");
    expect(lines.join("\n")).not.toContain("forgot to throw");
  });

  test("tells an agent on a session run to list what arrived, not --verify", () => {
    const notice = nothingArrivedNotice({
      ...base,
      agent: true,
      session: "my app",
    });
    expect(notice).toContain("local envelope list 'my app' --json");
    expect(notice).not.toContain("--verify");
  });

  test("tells an agent to unset the variable that blocks the run's DSN", () => {
    expect(
      nothingArrivedNotice({
        ...base,
        agent: true,
        dsnBlockedBy: "http_proxy",
      }),
    ).toMatch(/^1\. .*unset http_proxy for this run\.$/m);
  });

  test("tells an agent whose SDK sent only housekeeping to capture something", () => {
    expect(
      nothingArrivedNotice({
        ...base,
        agent: true,
        housekeeping: new Set(["session"]),
      }),
    ).toContain(
      "1. The SDK reaches Sentry Local, so make it capture something",
    );
  });

  test("tells a Worker to handle a request", () => {
    expect(nothingArrivedNotice({ ...base, worker: true })).toContain(
      "A Worker sends nothing until it handles a request.",
    );
  });
});
