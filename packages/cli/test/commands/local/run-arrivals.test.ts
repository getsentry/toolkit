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
    gaveDsn: false,
    userDsn: false,
    session: undefined,
    url: "http://127.0.0.1:8970",
  };

  test("says the SDK connected when only housekeeping arrived", () => {
    expect(
      nothingArrivedNotice({ ...base, housekeeping: new Set(["session"]) }),
    ).toBe(
      "The SDK connected but sent only session: no errors, traces, or logs reached Sentry Local.",
    );
  });

  test("names a DSN and the port to pin for a run without a session", () => {
    expect(nothingArrivedNotice(base)).toContain(
      "Set SENTRY_DSN=http://key@127.0.0.1:8970/0 and run with --port 8970, or use --session",
    );
  });

  test("says to create the session first, so its DSN outlives the run", () => {
    const notice = nothingArrivedNotice({ ...base, session: "api" });
    expect(notice).toContain("local session create api");
    expect(notice).toContain("local run --session api");
  });

  test("says where the events go when SENTRY_DSN is already set", () => {
    expect(nothingArrivedNotice({ ...base, userDsn: true })).toContain(
      "SENTRY_DSN is set",
    );
  });

  test("asks to check the SDK when the run already gave the app a DSN", () => {
    expect(nothingArrivedNotice({ ...base, gaveDsn: true })).toBe(
      "Nothing reached Sentry Local from this run. Check that the app starts the Sentry SDK.",
    );
  });
});
