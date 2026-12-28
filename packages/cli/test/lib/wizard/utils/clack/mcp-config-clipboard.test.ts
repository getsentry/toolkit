/**
 * The MCP config clipboard copy runs the clipboard tool without a shell: the
 * tool and its flags are spawned as argv, and the config goes in on stdin.
 * A fake `xclip` on PATH records the argv and stdin it got.
 */

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as ChildProcess from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { offerProjectScopedMcpConfig } from "../../../../../src/lib/wizard/utils/clack/mcp-config.js";
import { terminal } from "../../../../../src/lib/wizard/utils/clack/prompts.js";
import { TEST_TMP_DIR } from "../../../../constants.js";

vi.mock("node:child_process", async () => ({
  __esModule: true,
  ...(await vi.importActual<typeof ChildProcess>("node:child_process")),
}));

vi.mock("../../../../../src/lib/wizard/utils/clack/index.js", () => ({
  abortIfCancelled: vi.fn((value: unknown) => Promise.resolve(value)),
  showCopyPasteInstructions: vi.fn(),
}));

vi.mock("@clack/prompts", () => ({
  // Add the MCP config, then copy it to the clipboard.
  select: vi.fn().mockResolvedValueOnce("yes").mockResolvedValueOnce(true),
  multiselect: vi.fn().mockResolvedValueOnce(["jetbrains"]),
  log: { success: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

/** Writes `{ argv, stdin }` as JSON to `$CLIPBOARD_FILE`. */
const FAKE_XCLIP = `#!/usr/bin/env node
let stdin = "";
process.stdin.on("data", (chunk) => (stdin += chunk));
process.stdin.on("end", () => {
  require("node:fs").writeFileSync(
    process.env.CLIPBOARD_FILE,
    JSON.stringify({ argv: process.argv.slice(2), stdin }),
  );
});
`;

const PLATFORM = Object.getOwnPropertyDescriptor(process, "platform");

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(join(TEST_TMP_DIR, "mcp-config-clipboard-"));
  // Only a person at a terminal is asked whether to copy.
  vi.spyOn(terminal, "attached").mockReturnValue(true);
});

afterEach(async () => {
  if (PLATFORM) {
    Object.defineProperty(process, "platform", PLATFORM);
  }
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(tmpDir, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")("MCP config clipboard", () => {
  test("runs xclip with its flags as argv and no shell", async () => {
    const xclip = join(tmpDir, "xclip");
    const clipboardFile = join(tmpDir, "clipboard.json");
    await writeFile(xclip, FAKE_XCLIP);
    await chmod(xclip, 0o755);
    // Linux picks xclip; set it so the test runs the same on macOS.
    Object.defineProperty(process, "platform", { value: "linux" });
    vi.stubEnv("PATH", `${tmpDir}${delimiter}${process.env["PATH"] ?? ""}`);
    vi.stubEnv("CLIPBOARD_FILE", clipboardFile);
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const spawnSpy = vi.spyOn(ChildProcess, "spawn");

    await offerProjectScopedMcpConfig("my-org", "my-project");

    expect(spawnSpy).toHaveBeenCalledTimes(1);
    const [command, args, options] = spawnSpy.mock.calls[0] ?? [];
    expect([command, args]).toEqual(["xclip", ["-selection", "clipboard"]]);
    expect(options).not.toHaveProperty("shell", true);
    const received = JSON.parse(await readFile(clipboardFile, "utf8")) as {
      argv: string[];
      stdin: string;
    };
    expect(received.argv).toEqual(["-selection", "clipboard"]);
    expect(received.stdin).toContain("mcpServers");
  });
});
