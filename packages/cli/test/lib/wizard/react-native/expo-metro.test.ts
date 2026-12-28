import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateCode, parseModule } from "magicast";
import {
  addSentryToExpoMetroConfig,
  patchMetroInMemory,
} from "../../../../src/lib/wizard/react-native/expo-metro.js";
import { terminal } from "../../../../src/lib/wizard/utils/clack/prompts.js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  select: vi.fn(),
  log: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
    step: vi.fn(),
  },
}));

vi.mock("@clack/prompts", () => ({
  select: mocks.select,
  isCancel: (value: unknown) => typeof value === "symbol",
  cancel: vi.fn(),
  log: mocks.log,
}));

describe("expo-metro config", () => {
  test("patches minimal expo config", () => {
    const mod = parseModule(`
const { getDefaultConfig } = require("expo/metro-config");

/** @type {import('expo/metro-config').MetroConfig} */
const config = getDefaultConfig(__dirname);

config.resolver.assetExts.push(
  // Adds support for .db files for SQLite databases
  'db'
);

module.exports = config;
      `);

    const result = patchMetroInMemory(mod, "metro.config.js");
    expect(result).toBe("patched");
    expect(generateCode(mod.$ast).code).toBe(
      `
const {
  getSentryExpoConfig
} = require("@sentry/react-native/metro");

/** @type {import('expo/metro-config').MetroConfig} */
const config = getSentryExpoConfig(__dirname);

config.resolver.assetExts.push(
  // Adds support for .db files for SQLite databases
  'db'
);

module.exports = config;
`.trim(),
    );
  });

  test("keeps expo metro config if other imports are present", () => {
    const mod = parseModule(`
const { getDefaultConfig, otherExport } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);

module.exports = config;
      `);

    const result = patchMetroInMemory(mod, "metro.config.js");
    expect(result).toBe("patched");
    expect(generateCode(mod.$ast).code).toBe(
      `
const { getDefaultConfig, otherExport } = require("expo/metro-config");

const {
  getSentryExpoConfig
} = require("@sentry/react-native/metro");

const config = getSentryExpoConfig(__dirname);

module.exports = config;
`.trim(),
    );
  });

  test("does not modify when sentry already present", () => {
    const mod = parseModule(`
const { getSentryExpoConfig } = require("@sentry/react-native/metro");
`);

    const result = patchMetroInMemory(mod, "metro.config.js");
    expect(result).toBe("already-configured");
    expect(generateCode(mod.$ast).code).toBe(
      `
const { getSentryExpoConfig } = require("@sentry/react-native/metro");
`.trim(),
    );
  });
});

describe("addSentryToExpoMetroConfig", () => {
  const originalCwd = process.cwd();
  let dir: string;

  beforeEach(() => {
    vi.clearAllMocks();
    // Answers "Did you apply the snippet above?" when instructions are shown.
    mocks.select.mockResolvedValue(true);
    vi.spyOn(terminal, "attached").mockReturnValue(true);
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    dir = mkdtempSync(join(tmpdir(), "rn-wizard-expo-metro-"));
    process.chdir(dir);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  test("leaves a metro.config.js that already has Sentry alone, without a failure or instructions", async () => {
    // What the first run writes.
    const config = `const { getSentryExpoConfig } = require("@sentry/react-native/metro");

const config = getSentryExpoConfig(__dirname);

module.exports = config;
`;
    writeFileSync("metro.config.js", config);

    await addSentryToExpoMetroConfig();

    expect(readFileSync("metro.config.js", "utf8")).toBe(config);
    const info = mocks.log.info.mock.calls.map(([message]) => String(message));
    expect(
      info.filter((message) => message.includes("already has Sentry")),
    ).toHaveLength(1);
    expect(mocks.log.error).not.toHaveBeenCalled();
    expect(mocks.log.warn).not.toHaveBeenCalled();
    expect(mocks.log.step).not.toHaveBeenCalled();
    expect(mocks.select).not.toHaveBeenCalled();
  });

  test("shows the instructions when it can't patch the config", async () => {
    writeFileSync("metro.config.js", "module.exports = {};\n");

    await addSentryToExpoMetroConfig();

    expect(mocks.log.error).toHaveBeenCalledWith(
      expect.stringContaining("Could not patch"),
    );
    expect(mocks.log.step).toHaveBeenCalledWith(
      expect.stringContaining("Add the following code"),
    );
    expect(mocks.select).toHaveBeenCalledOnce();
  });
});
