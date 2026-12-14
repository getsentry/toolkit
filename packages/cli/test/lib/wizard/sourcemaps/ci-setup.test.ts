/**
 * `setupCI` for the tools that upload with `sentry` commands: which prompts
 * it shows and which environment variables it tells the user to set in CI.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { clackMocks } = vi.hoisted(() => ({
  clackMocks: {
    select: vi.fn(),
    isCancel: vi.fn(() => false),
    log: {
      info: vi.fn(),
      step: vi.fn(),
      success: vi.fn(),
      warn: vi.fn(),
    },
  },
}));

vi.mock("@clack/prompts", () => clackMocks);

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setupCI } from "../../../../src/lib/wizard/sourcemaps/ci.js";
import { terminal } from "../../../../src/lib/wizard/utils/clack/prompts.js";

let stdout: string;

beforeEach(() => {
  stdout = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    stdout += String(chunk);
    return true;
  });
  // Every select answers "yes": using CI, added the script, configured CI
  clackMocks.select.mockResolvedValue(true);
  // The CI steps are asked only of a person at a terminal.
  vi.spyOn(terminal, "attached").mockReturnValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const uploadTarget = { org: "my-org", project: "my-project" };

const selfHostedTarget = {
  ...uploadTarget,
  url: "https://sentry.example.com/",
};

describe("setupCI", () => {
  it("names only the auth token for Wrangler on sentry.io", async () => {
    await setupCI("wrangler", "sntrys_tok", uploadTarget);

    expect(stdout).toContain("SENTRY_AUTH_TOKEN=sntrys_tok");
    expect(stdout).not.toContain("SENTRY_ORG");
    expect(stdout).not.toContain("SENTRY_PROJECT");
    expect(stdout).not.toContain("SENTRY_URL");
  });

  it("adds the org, project and URL for Wrangler on self-hosted Sentry", async () => {
    await setupCI("wrangler", "sntrys_tok", selfHostedTarget);

    expect(stdout).toContain("SENTRY_AUTH_TOKEN=sntrys_tok");
    expect(stdout).toContain("SENTRY_ORG=my-org");
    expect(stdout).toContain("SENTRY_PROJECT=my-project");
    expect(stdout).toContain("SENTRY_URL=https://sentry.example.com/");
  });

  it("does not ask to add the upload script to CI for Wrangler, whose post-deploy script runs it", async () => {
    await setupCI("wrangler", "sntrys_tok", uploadTarget);

    // "Using CI?" and "Configured CI?" only
    expect(clackMocks.select).toHaveBeenCalledTimes(2);
  });

  it("asks to add the upload script to CI for the generic flow", async () => {
    await setupCI("sentry-cli", "sntrys_tok", selfHostedTarget);

    expect(clackMocks.select).toHaveBeenCalledTimes(3);
    expect(stdout).toContain("SENTRY_ORG=my-org");
  });

  it("doesn't ask about CI when the project has a CI config", async () => {
    const originalCwd = process.cwd();
    const dir = mkdtempSync(join(tmpdir(), "ci-setup-"));
    mkdirSync(join(dir, ".github", "workflows"), { recursive: true });
    process.chdir(dir);
    try {
      await setupCI("wrangler", "sntrys_tok", uploadTarget);
    } finally {
      process.chdir(originalCwd);
      rmSync(dir, { recursive: true, force: true });
    }

    // "Configured CI?" only
    expect(clackMocks.select).toHaveBeenCalledTimes(1);
    expect(clackMocks.log.info).toHaveBeenCalledWith(
      expect.stringContaining("yes (found .github/workflows)"),
    );
    expect(stdout).toContain("SENTRY_AUTH_TOKEN=sntrys_tok");
  });

  it("logs the CI steps as follow-ups without a terminal", async () => {
    vi.mocked(terminal.attached).mockReturnValue(false);

    await setupCI("sentry-cli", "sntrys_tok", uploadTarget);

    // "Using CI?" only
    expect(clackMocks.select).toHaveBeenCalledTimes(1);
    expect(clackMocks.log.warn).toHaveBeenCalledWith(
      "Follow-up: Set the environment variables above in your CI.",
    );
  });

  it("names only the auth token for bundler plugins, even on self-hosted Sentry", async () => {
    await setupCI("vite", "sntrys_tok", selfHostedTarget);

    expect(stdout).toContain("SENTRY_AUTH_TOKEN=sntrys_tok");
    expect(stdout).not.toContain("SENTRY_ORG");
  });
});
