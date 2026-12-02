import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addSentryInit,
  wrapRootComponent,
} from "../../../../src/lib/wizard/react-native/javascript.js";
import { Sentry } from "../../../../src/lib/wizard/telemetry.js";

const mocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  failWritesTo: undefined as string | undefined,
}));

vi.mock("@clack/prompts", () => ({
  isCancel: () => false,
  log: {
    step: vi.fn(),
    success: mocks.success,
    warn: vi.fn(),
    error: mocks.error,
  },
}));

// Fail writes to one file name, so the wizard's own write fails while the
// test can still set up files.
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    writeFileSync: vi.fn((...args: Parameters<typeof actual.writeFileSync>) => {
      if (basename(String(args[0])) === mocks.failWritesTo) {
        throw new Error("EACCES: permission denied");
      }
      actual.writeFileSync(...args);
    }),
  };
});

describe("javascript write errors", () => {
  const originalCwd = process.cwd();
  let dir: string;
  let appPath: string;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Sentry, "setTag");
    dir = mkdtempSync(join(tmpdir(), "rn-wizard-js-"));
    process.chdir(dir);
    appPath = join(dir, "App.js");
  });

  afterEach(() => {
    mocks.failWritesTo = undefined;
    process.chdir(originalCwd);
    rmSync(dir, { recursive: true, force: true });
  });

  it("addSentryInit does not report success when the write fails", async () => {
    const source = `import { View } from 'react-native';\n\nexport default function App() {}\n`;
    writeFileSync(appPath, source);
    mocks.failWritesTo = "App.js";

    await addSentryInit({ dsn: "dsn" });

    expect(readFileSync(appPath, "utf-8")).toBe(source);
    expect(mocks.error).toHaveBeenCalledOnce();
    expect(mocks.success).not.toHaveBeenCalled();
    expect(Sentry.setTag).not.toHaveBeenCalledWith(
      "app-js-file-status",
      "added-sentry-init",
    );
  });

  it("wrapRootComponent does not report success when the write fails", async () => {
    const source = `import * as Sentry from '@sentry/react-native';\n\nconst App = () => null;\n\nexport default App;\n`;
    writeFileSync(appPath, source);
    mocks.failWritesTo = "App.js";

    await wrapRootComponent();

    expect(readFileSync(appPath, "utf-8")).toBe(source);
    expect(mocks.error).toHaveBeenCalledOnce();
    expect(mocks.success).not.toHaveBeenCalled();
    expect(Sentry.setTag).not.toHaveBeenCalledWith(
      "app-js-file-status",
      "added-sentry-wrap",
    );
  });
});
