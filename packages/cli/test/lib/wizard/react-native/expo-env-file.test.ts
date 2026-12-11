import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addExpoEnvLocal } from "../../../../src/lib/wizard/react-native/expo-env-file.js";

vi.mock("@clack/prompts", () => ({
  log: { info: vi.fn(), success: vi.fn(), error: vi.fn() },
}));

const config = {
  authToken: "sntrys_new",
  org: "org-slug",
  project: "project-slug",
  url: "https://sentry.io/",
};

describe("addExpoEnvLocal", () => {
  const originalCwd = process.cwd();
  let dir: string;
  let envPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "rn-wizard-env-"));
    process.chdir(dir);
    envPath = join(dir, ".env.local");
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(dir, { recursive: true, force: true });
  });

  it("starts the appended token on a new line when the file has no trailing newline", async () => {
    writeFileSync(envPath, "EXPO_PUBLIC_API_URL=https://example.com");

    await expect(addExpoEnvLocal(config)).resolves.toBe(true);

    expect(readFileSync(envPath, "utf-8")).toBe(
      "EXPO_PUBLIC_API_URL=https://example.com\n#DO NOT COMMIT THIS\nSENTRY_AUTH_TOKEN=sntrys_new\n",
    );
  });

  it("replaces an existing auth token instead of adding a second one", async () => {
    writeFileSync(
      envPath,
      "#DO NOT COMMIT THIS\nSENTRY_AUTH_TOKEN=sntrys_old\nEXPO_PUBLIC_API_URL=https://example.com\n",
    );

    await expect(addExpoEnvLocal(config)).resolves.toBe(true);

    expect(readFileSync(envPath, "utf-8")).toBe(
      "#DO NOT COMMIT THIS\nSENTRY_AUTH_TOKEN=sntrys_new\nEXPO_PUBLIC_API_URL=https://example.com\n",
    );
  });

  it("adds .env.local to .gitignore once when run twice", async () => {
    writeFileSync(join(dir, ".gitignore"), "node_modules/\n");

    await addExpoEnvLocal(config);
    await addExpoEnvLocal(config);

    const lines = readFileSync(join(dir, ".gitignore"), "utf-8").split("\n");
    expect(lines.filter((line) => line === ".env.local")).toHaveLength(1);
  });

  it("counts a .env.local line with whitespace around it as listed", async () => {
    const gitignore = "node_modules/\n  .env.local \n";
    writeFileSync(join(dir, ".gitignore"), gitignore);

    await addExpoEnvLocal(config);

    expect(readFileSync(join(dir, ".gitignore"), "utf-8")).toBe(gitignore);
  });
});
