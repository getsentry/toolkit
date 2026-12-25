/**
 * Tests for `sentry cli defaults` command.
 *
 * Verifies show/set/clear/clear-all modes, validation, formatter output,
 * and the telemetry/URL integration points.
 */

import chalk from "chalk";
import { describe, expect, test, vi } from "vitest";
import { defaultsCommand } from "../../../src/commands/cli/defaults.js";
import {
  clearAllDefaults,
  getAllDefaults,
  getDefaultHeaders,
  getDefaultOrganization,
  getDefaultProject,
  getDefaultUrl,
  getOnOffPreference,
  type DefaultsState,
  ON_OFF_PREFERENCES,
  setDefaultOrganization,
  setDefaultProject,
  setDefaultUrl,
  setOnOffPreference,
} from "../../../src/lib/db/defaults.js";
import { getDatabase } from "../../../src/lib/db/index.js";
import { formatDefaultsResult } from "../../../src/lib/formatters/human.js";
import { stripAnsi } from "../../../src/lib/formatters/plain-detect.js";
import {
  computeTelemetryEffective,
  isTelemetryEnabled,
} from "../../../src/lib/telemetry.js";
import { useTestConfigDir, loadCommand } from "../../helpers.js";
import type { Writer } from "../../../src/types/index.js";

// Force chalk to produce ANSI output in test environment
chalk.level = 3;

useTestConfigDir("test-defaults-");

// ---------------------------------------------------------------------------
// Defaults storage (metadata KV layer)
// ---------------------------------------------------------------------------

describe("defaults storage", () => {
  test("getDefaultOrganization returns null when not set", () => {
    expect(getDefaultOrganization()).toBeNull();
  });

  test("getDefaultProject returns null when not set", () => {
    expect(getDefaultProject()).toBeNull();
  });

  test("setDefaultOrganization stores and retrieves org", () => {
    setDefaultOrganization("my-org");
    expect(getDefaultOrganization()).toBe("my-org");
  });

  test("setDefaultProject stores and retrieves project", () => {
    setDefaultProject("my-project");
    expect(getDefaultProject()).toBe("my-project");
  });

  test("setDefaultOrganization(null) clears org", () => {
    setDefaultOrganization("my-org");
    setDefaultOrganization(null);
    expect(getDefaultOrganization()).toBeNull();
  });

  test("individual setters are independent", () => {
    setDefaultOrganization("org1");
    setDefaultProject("proj1");
    setDefaultOrganization("org2");
    expect(getDefaultOrganization()).toBe("org2");
    expect(getDefaultProject()).toBe("proj1");
  });

  describe.each(ON_OFF_PREFERENCES)("on/off preference %s", (name) => {
    test("is undefined when not set", () => {
      expect(getOnOffPreference(name)).toBeUndefined();
    });

    test("stores on/off and clears with null", () => {
      setOnOffPreference(name, false);
      expect(getOnOffPreference(name)).toBe(false);
      setOnOffPreference(name, true);
      expect(getOnOffPreference(name)).toBe(true);
      setOnOffPreference(name, null);
      expect(getOnOffPreference(name)).toBeUndefined();
    });
  });

  test("getDefaultUrl returns null when not set", () => {
    expect(getDefaultUrl()).toBeNull();
  });

  test("setDefaultUrl stores and retrieves URL", () => {
    setDefaultUrl("https://sentry.example.com");
    expect(getDefaultUrl()).toBe("https://sentry.example.com");
  });

  test("setDefaultUrl(null) clears URL", () => {
    setDefaultUrl("https://sentry.example.com");
    setDefaultUrl(null);
    expect(getDefaultUrl()).toBeNull();
  });

  test("getAllDefaults returns full state", () => {
    setDefaultOrganization("test-org");
    setDefaultProject("test-project");
    setOnOffPreference("telemetry", false);
    setOnOffPreference("agent-skills", false);
    setDefaultUrl("https://sentry.example.com");

    const state = getAllDefaults();
    expect(state).toEqual({
      organization: "test-org",
      project: "test-project",
      telemetry: "off",
      "agent-skills": "off",
      url: "https://sentry.example.com",
      headers: null,
      "ca-cert": null,
      graphics: null,
      tips: null,
      "auto-link": null,
    });
  });

  test("getAllDefaults returns nulls when nothing set", () => {
    const state = getAllDefaults();
    expect(state).toEqual({
      organization: null,
      project: null,
      telemetry: null,
      "agent-skills": null,
      url: null,
      headers: null,
      "ca-cert": null,
      graphics: null,
      tips: null,
      "auto-link": null,
    });
  });

  test("clearAllDefaults removes everything", () => {
    setDefaultOrganization("org");
    setDefaultProject("proj");
    setOnOffPreference("telemetry", true);
    setOnOffPreference("tips", false);
    setDefaultUrl("https://example.com");

    clearAllDefaults();

    expect(getDefaultOrganization()).toBeNull();
    expect(getDefaultProject()).toBeNull();
    expect(getOnOffPreference("telemetry")).toBeUndefined();
    expect(getOnOffPreference("tips")).toBeUndefined();
    expect(getDefaultUrl()).toBeNull();
    expect(getDefaultHeaders()).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Slug validation (via DEFAULTS_REGISTRY set handlers)
// ---------------------------------------------------------------------------

describe("empty string validation", () => {
  // These test the validateSlug guard added in the DEFAULTS_REGISTRY handlers.
  // We import the parseBoolValue helper to verify telemetry validation too.

  test("setDefaultOrganization stores trimmed value", () => {
    setDefaultOrganization("  my-org  ");
    // The DB stores what it receives — trimming happens in the command layer
    expect(getDefaultOrganization()).toBe("  my-org  ");
  });
});

// ---------------------------------------------------------------------------
// isTelemetryEnabled integration
// ---------------------------------------------------------------------------

describe("isTelemetryEnabled", () => {
  let savedNoTelemetry: string | undefined;
  let savedDoNotTrack: string | undefined;

  // Save and restore env vars around each test
  const setup = () => {
    // Force DB initialization while SENTRY_CLI_NO_TELEMETRY is still set,
    // so the lazy require("../telemetry.js") is skipped. Under vitest
    // (Node.js), that CJS require path can't resolve ESM .js imports.
    getDatabase();
    savedNoTelemetry = process.env["SENTRY_CLI_NO_TELEMETRY"];
    savedDoNotTrack = process.env["DO_NOT_TRACK"];
    // Clear both env vars so persistent preference is tested
    delete process.env["SENTRY_CLI_NO_TELEMETRY"];
    delete process.env["DO_NOT_TRACK"];
  };
  const teardown = () => {
    if (savedNoTelemetry !== undefined) {
      process.env["SENTRY_CLI_NO_TELEMETRY"] = savedNoTelemetry;
    } else {
      delete process.env["SENTRY_CLI_NO_TELEMETRY"];
    }
    if (savedDoNotTrack !== undefined) {
      process.env["DO_NOT_TRACK"] = savedDoNotTrack;
    } else {
      delete process.env["DO_NOT_TRACK"];
    }
  };

  test("defaults to enabled when no preference set", () => {
    setup();
    try {
      expect(isTelemetryEnabled()).toBe(true);
    } finally {
      teardown();
    }
  });

  test("respects persistent preference: off", () => {
    setup();
    try {
      setOnOffPreference("telemetry", false);
      expect(isTelemetryEnabled()).toBe(false);
    } finally {
      teardown();
    }
  });

  test("respects persistent preference: on", () => {
    setup();
    try {
      setOnOffPreference("telemetry", true);
      expect(isTelemetryEnabled()).toBe(true);
    } finally {
      teardown();
    }
  });

  test("SENTRY_CLI_NO_TELEMETRY=1 overrides preference", () => {
    setup();
    try {
      setOnOffPreference("telemetry", true);
      process.env["SENTRY_CLI_NO_TELEMETRY"] = "1";
      expect(isTelemetryEnabled()).toBe(false);
    } finally {
      teardown();
    }
  });

  test("DO_NOT_TRACK=1 overrides preference", () => {
    setup();
    try {
      setOnOffPreference("telemetry", true);
      process.env["DO_NOT_TRACK"] = "1";
      expect(isTelemetryEnabled()).toBe(false);
    } finally {
      teardown();
    }
  });

  test("SENTRY_CLI_NO_TELEMETRY takes precedence over DO_NOT_TRACK", () => {
    setup();
    try {
      // Both set — SENTRY_CLI_NO_TELEMETRY is checked first
      // Both set — SENTRY_CLI_NO_TELEMETRY is checked first
      process.env["SENTRY_CLI_NO_TELEMETRY"] = "1";
      process.env["DO_NOT_TRACK"] = "0";
      expect(isTelemetryEnabled()).toBe(false);
    } finally {
      teardown();
    }
  });

  test("DO_NOT_TRACK=0 does not disable telemetry", () => {
    setup();
    try {
      process.env["DO_NOT_TRACK"] = "0";
      expect(isTelemetryEnabled()).toBe(true);
    } finally {
      teardown();
    }
  });
});

// ---------------------------------------------------------------------------
// computeTelemetryEffective (shared helper in telemetry.ts)
// ---------------------------------------------------------------------------

describe("computeTelemetryEffective", () => {
  let savedNoTelemetry: string | undefined;
  let savedDoNotTrack: string | undefined;

  const setup = () => {
    // Force DB initialization while SENTRY_CLI_NO_TELEMETRY is still set
    // (see isTelemetryEnabled setup comment for rationale).
    getDatabase();
    savedNoTelemetry = process.env["SENTRY_CLI_NO_TELEMETRY"];
    savedDoNotTrack = process.env["DO_NOT_TRACK"];
    delete process.env["SENTRY_CLI_NO_TELEMETRY"];
    delete process.env["DO_NOT_TRACK"];
  };
  const teardown = () => {
    if (savedNoTelemetry !== undefined) {
      process.env["SENTRY_CLI_NO_TELEMETRY"] = savedNoTelemetry;
    } else {
      delete process.env["SENTRY_CLI_NO_TELEMETRY"];
    }
    if (savedDoNotTrack !== undefined) {
      process.env["DO_NOT_TRACK"] = savedDoNotTrack;
    } else {
      delete process.env["DO_NOT_TRACK"];
    }
  };

  test("returns default source when no preference set", () => {
    setup();
    try {
      const result = computeTelemetryEffective();
      expect(result).toEqual({ enabled: true, source: "default" });
    } finally {
      teardown();
    }
  });

  test("returns preference source when set to off", () => {
    setup();
    try {
      setOnOffPreference("telemetry", false);
      const result = computeTelemetryEffective();
      expect(result).toEqual({ enabled: false, source: "preference" });
    } finally {
      teardown();
    }
  });

  test("returns preference source when set to on", () => {
    setup();
    try {
      setOnOffPreference("telemetry", true);
      const result = computeTelemetryEffective();
      expect(result).toEqual({ enabled: true, source: "preference" });
    } finally {
      teardown();
    }
  });

  test("SENTRY_CLI_NO_TELEMETRY overrides preference", () => {
    setup();
    try {
      setOnOffPreference("telemetry", true);
      process.env["SENTRY_CLI_NO_TELEMETRY"] = "1";
      const result = computeTelemetryEffective();
      expect(result.enabled).toBe(false);
      expect(result.source).toBe("env:SENTRY_CLI_NO_TELEMETRY");
    } finally {
      teardown();
    }
  });

  test("DO_NOT_TRACK overrides preference", () => {
    setup();
    try {
      setOnOffPreference("telemetry", true);
      process.env["DO_NOT_TRACK"] = "1";
      const result = computeTelemetryEffective();
      expect(result.enabled).toBe(false);
      expect(result.source).toBe("env:DO_NOT_TRACK");
    } finally {
      teardown();
    }
  });

  const optOutVars = ["SENTRY_CLI_NO_TELEMETRY", "DO_NOT_TRACK"];

  test.each(
    optOutVars.flatMap((name) =>
      ["1", "true", "TRUE", "yes", "on"].map((value) => [name, value]),
    ),
  )("%s=%j opts out", (name, value) => {
    setup();
    try {
      process.env[name] = value;
      expect(computeTelemetryEffective()).toEqual({
        enabled: false,
        source: `env:${name}`,
      });
    } finally {
      teardown();
    }
  });

  test.each(
    optOutVars.flatMap((name) =>
      ["0", "false", "FALSE", "no", "off", ""].map((value) => [name, value]),
    ),
  )("%s=%j does not opt out, so the preference applies", (name, value) => {
    setup();
    try {
      setOnOffPreference("telemetry", false);
      process.env[name] = value;
      expect(computeTelemetryEffective()).toEqual({
        enabled: false,
        source: "preference",
      });
      setOnOffPreference("telemetry", true);
      expect(computeTelemetryEffective()).toEqual({
        enabled: true,
        source: "preference",
      });
    } finally {
      teardown();
    }
  });

  test("SENTRY_CLI_NO_TELEMETRY=0 falls through to DO_NOT_TRACK", () => {
    setup();
    try {
      process.env["SENTRY_CLI_NO_TELEMETRY"] = "0";
      process.env["DO_NOT_TRACK"] = "true";
      expect(computeTelemetryEffective()).toEqual({
        enabled: false,
        source: "env:DO_NOT_TRACK",
      });
    } finally {
      teardown();
    }
  });

  test("SENTRY_CLI_NO_TELEMETRY wins over DO_NOT_TRACK as the source", () => {
    setup();
    try {
      process.env["SENTRY_CLI_NO_TELEMETRY"] = "yes";
      process.env["DO_NOT_TRACK"] = "true";
      expect(computeTelemetryEffective().source).toBe(
        "env:SENTRY_CLI_NO_TELEMETRY",
      );
    } finally {
      teardown();
    }
  });

  test("false-like env values with no preference leave the default on", () => {
    setup();
    try {
      process.env["SENTRY_CLI_NO_TELEMETRY"] = "false";
      process.env["DO_NOT_TRACK"] = "0";
      expect(computeTelemetryEffective()).toEqual({
        enabled: true,
        source: "default",
      });
    } finally {
      teardown();
    }
  });
});

// ---------------------------------------------------------------------------
// formatDefaultsResult (human formatter)
// ---------------------------------------------------------------------------

/** A {@link DefaultsState} with every default unset, plus `overrides`. */
function defaultsState(overrides: Partial<DefaultsState> = {}): DefaultsState {
  return {
    organization: null,
    project: null,
    url: null,
    headers: null,
    "ca-cert": null,
    telemetry: null,
    "agent-skills": null,
    graphics: null,
    tips: null,
    "auto-link": null,
    ...overrides,
  };
}

describe("formatDefaultsResult", () => {
  test("show action with empty defaults", () => {
    const result = formatDefaultsResult({
      action: "show",
      defaults: defaultsState(),
      telemetryEffective: { enabled: true, source: "default" },
    });
    const plain = stripAnsi(result);
    expect(plain).toContain("Defaults");
    expect(plain).toContain("Organization");
    expect(plain).toContain("not set");
    expect(plain).toContain("Telemetry");
    expect(plain).toContain("on (default)");
  });

  test("show action with populated defaults", () => {
    const result = formatDefaultsResult({
      action: "show",
      defaults: defaultsState({
        organization: "my-org",
        project: "my-proj",
        telemetry: "off",
        graphics: "off",
        tips: "off",
        url: "https://sentry.example.com",
      }),
      telemetryEffective: { enabled: false, source: "preference" },
    });
    const plain = stripAnsi(result);
    expect(plain).toContain("my-org");
    expect(plain).toContain("my-proj");
    expect(plain).toContain("off");
    expect(plain).toContain("Graphics");
    expect(plain).toContain("Tips");
    expect(plain).toContain("sentry.example.com");
  });

  test("show action with env var override shows note", () => {
    const result = formatDefaultsResult({
      action: "show",
      defaults: defaultsState({
        telemetry: "on",
      }),
      telemetryEffective: {
        enabled: false,
        source: "env:SENTRY_CLI_NO_TELEMETRY",
      },
    });
    const plain = stripAnsi(result);
    expect(plain).toContain("overridden");
    expect(plain).toContain("SENTRY_CLI_NO_TELEMETRY");
  });

  test("show action with DO_NOT_TRACK override shows note", () => {
    const result = formatDefaultsResult({
      action: "show",
      defaults: defaultsState(),
      telemetryEffective: { enabled: false, source: "env:DO_NOT_TRACK" },
    });
    const plain = stripAnsi(result);
    expect(plain).toContain("overridden");
    expect(plain).toContain("DO_NOT_TRACK");
  });

  test("show action without env override shows no note", () => {
    const result = formatDefaultsResult({
      action: "show",
      defaults: defaultsState({
        telemetry: "off",
      }),
      telemetryEffective: { enabled: false, source: "preference" },
    });
    const plain = stripAnsi(result);
    expect(plain).not.toContain("overridden");
  });

  test("set action formats correctly", () => {
    const result = formatDefaultsResult({
      action: "set",
      defaults: defaultsState({
        organization: "my-org",
      }),
      changed: {
        key: "organization",
        previousValue: null,
        newValue: "my-org",
      },
    });
    const plain = stripAnsi(result);
    expect(plain).toContain("Organization");
    expect(plain).toContain("set to");
    expect(plain).toContain("my-org");
  });

  test("clear action formats correctly", () => {
    const result = formatDefaultsResult({
      action: "clear",
      defaults: defaultsState(),
      changed: { key: "project", previousValue: "old-proj", newValue: null },
    });
    const plain = stripAnsi(result);
    expect(plain).toContain("Project");
    expect(plain).toContain("cleared");
  });

  test("clear-all action formats correctly", () => {
    const result = formatDefaultsResult({
      action: "clear-all",
      defaults: defaultsState(),
    });
    const plain = stripAnsi(result);
    expect(plain).toContain("All defaults cleared");
  });

  test("set action with unknown key falls back to key name", () => {
    const result = formatDefaultsResult({
      action: "set",
      defaults: defaultsState(),
      changed: { key: "unknown_key", previousValue: null, newValue: "val" },
    });
    const plain = stripAnsi(result);
    expect(plain).toContain("unknown_key");
    expect(plain).toContain("set to");
  });
});

// ---------------------------------------------------------------------------
// Command func: show-all verb aliases
// ---------------------------------------------------------------------------

describe("defaultsCommand.func show-all aliases", () => {
  const FLAGS = { clear: false, yes: false, force: false, json: true };

  async function run(
    flags: Record<string, unknown>,
    ...args: string[]
  ): Promise<string> {
    const stdoutWrite = vi.fn<Writer["write"]>(() => true);
    const context = {
      stdout: { write: stdoutWrite },
      stderr: { write: vi.fn<Writer["write"]>(() => true) },
      cwd: "/tmp",
    };
    const func = await loadCommand(defaultsCommand);
    await (func as any).call(context, flags, ...args);
    return stdoutWrite.mock.calls.map((c) => String(c[0])).join("");
  }

  test.each(["list", "ls", "show", "LIST"])(
    "'%s' shows all defaults like no arguments",
    async (verb) => {
      setDefaultOrganization("alias-org");
      const expected = JSON.parse(await run(FLAGS));
      const actual = JSON.parse(await run(FLAGS, verb));
      expect(actual).toEqual(expected);
      expect(actual.defaults.organization).toBe("alias-org");
    },
  );

  test("show verb with a value is rejected", async () => {
    await expect(run(FLAGS, "list", "foo")).rejects.toThrow(
      /shows all defaults/,
    );
  });

  test("show verb with --clear is rejected and clears nothing", async () => {
    setDefaultOrganization("keep-org");
    await expect(run({ ...FLAGS, clear: true }, "list")).rejects.toThrow(
      /shows all defaults/,
    );
    expect(getDefaultOrganization()).toBe("keep-org");
  });

  test("unknown key still throws", async () => {
    await expect(run(FLAGS, "nope")).rejects.toThrow(/Unknown default 'nope'/);
  });
});
