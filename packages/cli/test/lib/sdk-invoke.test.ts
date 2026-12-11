/**
 * Unit tests for the SDK invoke layer.
 *
 * Focuses on `applyFlagDefaults` which replicates Stricli's default
 * application for the SDK direct-invoke path (bypasses Stricli parsing).
 */

import { describe, expect, test } from "vitest";
import {
  applyFlagDefaults,
  buildInvoker,
  buildRunner,
  type FlagDef,
  parseOutput,
} from "../../src/lib/sdk-invoke.js";
import { useTestConfigDir } from "../helpers.js";

useTestConfigDir("sdk-invoke-");

// ---------------------------------------------------------------------------
// applyFlagDefaults — parsed flags with defaults
// ---------------------------------------------------------------------------

describe("applyFlagDefaults: parsed flags with defaults", () => {
  test("calls parse on string default when flag is missing", () => {
    const flagDefs: Record<string, FlagDef> = {
      period: {
        kind: "parsed",
        default: "7d",
        parse: (v: string) => ({ type: "relative", period: v }),
      },
    };
    const result = applyFlagDefaults({}, flagDefs);
    expect(result["period"]).toEqual({ type: "relative", period: "7d" });
  });

  test("calls parse on string default when flag value is undefined", () => {
    const flagDefs: Record<string, FlagDef> = {
      period: {
        kind: "parsed",
        default: "90d",
        parse: (v: string) => ({ type: "relative", period: v }),
      },
    };
    const result = applyFlagDefaults({ period: undefined }, flagDefs);
    expect(result["period"]).toEqual({ type: "relative", period: "90d" });
  });

  test("preserves caller-provided value over default", () => {
    const flagDefs: Record<string, FlagDef> = {
      period: {
        kind: "parsed",
        default: "7d",
        parse: (v: string) => ({ type: "relative", period: v }),
      },
    };
    const callerValue = { type: "relative", period: "24h" };
    const result = applyFlagDefaults({ period: callerValue }, flagDefs);
    expect(result["period"]).toBe(callerValue);
  });

  test("handles parse function that returns a number", () => {
    const flagDefs: Record<string, FlagDef> = {
      limit: {
        kind: "parsed",
        default: "25",
        parse: (v: string) => Number(v),
      },
    };
    const result = applyFlagDefaults({}, flagDefs);
    expect(result["limit"]).toBe(25);
  });

  test("re-throws if parse function rejects its own default", () => {
    const flagDefs: Record<string, FlagDef> = {
      period: {
        kind: "parsed",
        default: "invalid",
        parse: () => {
          throw new Error("parse error");
        },
      },
    };
    expect(() => applyFlagDefaults({}, flagDefs)).toThrow("parse error");
  });
});

// ---------------------------------------------------------------------------
// applyFlagDefaults — boolean flags
// ---------------------------------------------------------------------------

describe("applyFlagDefaults: boolean flags", () => {
  test("applies raw boolean default", () => {
    const flagDefs: Record<string, FlagDef> = {
      json: { kind: "boolean", default: false },
      fresh: { kind: "boolean", default: false },
    };
    const result = applyFlagDefaults({}, flagDefs);
    expect(result["json"]).toBe(false);
    expect(result["fresh"]).toBe(false);
  });

  test("preserves caller-provided boolean over default", () => {
    const flagDefs: Record<string, FlagDef> = {
      fresh: { kind: "boolean", default: false },
    };
    const result = applyFlagDefaults({ fresh: true }, flagDefs);
    expect(result["fresh"]).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// applyFlagDefaults — variadic flags
// ---------------------------------------------------------------------------

describe("applyFlagDefaults: variadic flags", () => {
  const flagDefs: Record<string, FlagDef> = {
    field: { kind: "parsed", parse: String, variadic: true, optional: true },
    environment: {
      kind: "parsed",
      parse: String,
      variadic: ",",
      optional: true,
    },
    dataset: { kind: "parsed", parse: String, optional: true },
  };

  test("wraps a scalar caller value in an array", () => {
    // Stricli always hands variadic flags to the handler as arrays (CLI-28C).
    const result = applyFlagDefaults(
      { field: "title", environment: "prod", dataset: "spans" },
      flagDefs,
    );
    expect(result["field"]).toEqual(["title"]);
    expect(result["environment"]).toEqual(["prod"]);
    expect(result["dataset"]).toBe("spans");
  });

  test("keeps caller arrays unchanged", () => {
    const fields = ["title", "count()"];
    const result = applyFlagDefaults({ field: fields }, flagDefs);
    expect(result["field"]).toBe(fields);
  });
});

// ---------------------------------------------------------------------------
// applyFlagDefaults — enum flags
// ---------------------------------------------------------------------------

describe("applyFlagDefaults: enum flags", () => {
  test("applies raw enum default", () => {
    const flagDefs: Record<string, FlagDef> = {
      sort: { kind: "enum", default: "date" },
    };
    const result = applyFlagDefaults({}, flagDefs);
    expect(result["sort"]).toBe("date");
  });
});

// ---------------------------------------------------------------------------
// applyFlagDefaults — optional flags without defaults
// ---------------------------------------------------------------------------

describe("applyFlagDefaults: optional flags without defaults", () => {
  test("does not inject value for optional flag with no default", () => {
    const flagDefs: Record<string, FlagDef> = {
      query: { kind: "parsed", optional: true },
    };
    const result = applyFlagDefaults({}, flagDefs);
    expect("query" in result).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// applyFlagDefaults — strips undefined, preserves other falsy values
// ---------------------------------------------------------------------------

describe("applyFlagDefaults: undefined stripping", () => {
  test("strips undefined values from input flags", () => {
    const flagDefs: Record<string, FlagDef> = {};
    const result = applyFlagDefaults(
      { a: undefined, b: null, c: 0, d: "", e: false },
      flagDefs,
    );
    expect("a" in result).toBe(false);
    expect(result["b"]).toBeNull();
    expect(result["c"]).toBe(0);
    expect(result["d"]).toBe("");
    expect(result["e"]).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// applyFlagDefaults — multiple flags combined
// ---------------------------------------------------------------------------

describe("applyFlagDefaults: combined scenario", () => {
  test("applies defaults for missing flags while preserving provided ones", () => {
    const flagDefs: Record<string, FlagDef> = {
      period: {
        kind: "parsed",
        default: "7d",
        parse: (v: string) => ({ type: "relative", period: v }),
      },
      limit: {
        kind: "parsed",
        default: "25",
        parse: (v: string) => Number(v),
      },
      sort: { kind: "enum", default: "date" },
      fresh: { kind: "boolean", default: false },
      query: { kind: "parsed", optional: true },
    };
    const result = applyFlagDefaults({ limit: 50, query: undefined }, flagDefs);
    // period: default applied via parse
    expect(result["period"]).toEqual({ type: "relative", period: "7d" });
    // limit: caller value preserved
    expect(result["limit"]).toBe(50);
    // sort: default applied (raw)
    expect(result["sort"]).toBe("date");
    // fresh: default applied (raw)
    expect(result["fresh"]).toBe(false);
    // query: undefined stripped, no default → absent
    expect("query" in result).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// parseOutput — binary vs textual capture
// ---------------------------------------------------------------------------

/** Narrow parsed output to bytes, failing clearly when it is not binary. */
function asBytes(value: unknown): Uint8Array {
  if (!(value instanceof Uint8Array)) {
    throw new Error(`Expected Uint8Array output, got ${typeof value}`);
  }
  return value;
}

describe("parseOutput: binary output", () => {
  test("returns raw bytes when a chunk is a Uint8Array (no comma-decimal coercion)", () => {
    // PNG signature — a byte-for-byte round-trip is required so SDK/run()
    // callers downloading attachments get faithful data, not "137,80,78,71".
    const png = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
    const result = parseOutput(undefined, [png]);
    expect(result).toBeInstanceOf(Uint8Array);
    expect([...asBytes(result)]).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
  });

  test("concatenates mixed string and binary chunks as bytes", () => {
    const result = parseOutput(undefined, ["AB", new Uint8Array([0x00, 0xff])]);
    expect([...asBytes(result)]).toEqual([0x41, 0x42, 0x00, 0xff]);
  });

  test("still JSON-parses textual chunks", () => {
    const result = parseOutput(undefined, ['{"ok":true}']);
    expect(result).toEqual({ ok: true });
  });

  test("prefers captured object over stdout chunks", () => {
    const obj = { id: 1 };
    expect(parseOutput(obj, ["ignored"])).toBe(obj);
  });
});

describe("buildInvoker: lazily parsed positionals", () => {
  test("a command's target positional is parsed and validated", async () => {
    // The SDK passes raw strings; the command wrapper parses the target, so
    // project view rejects it instead of falling back to auto-detection.
    const invoke = buildInvoker({ token: "sntrys_test" });
    await expect(
      invoke(["project", "view"], {}, ["@latest"]) as Promise<unknown>,
    ).rejects.toThrow("is an issue selector");
  });

  test("resolution sees the command path and the destructive guard", async () => {
    // The usage hint names the command from the SDK's command path, and
    // project delete refuses to auto-detect an omitted target.
    const invoke = buildInvoker({ token: "sntrys_test" });
    await expect(
      invoke(["project", "delete"], { yes: true }, []) as Promise<unknown>,
    ).rejects.toThrow("sentry project delete <org>/<project>");
  });
});

describe("buildRunner: failures", () => {
  test("rejects with the command's error when Stricli fails without throwing", async () => {
    // Stricli's run() records an argument error as `exitCode ??= code`.
    const run = buildRunner({ token: "sntrys_test", telemetry: false });
    await expect(
      run("org", "list", "--limit=abc") as Promise<unknown>,
    ).rejects.toThrow('Failed to parse "abc" for limit');
  });
});
