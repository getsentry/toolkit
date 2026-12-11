import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addGenerateMetadataFunction } from "../../../../src/lib/wizard/nextjs/nextjs-wizard.js";
import { getRootLayoutWithGenerateMetadata } from "../../../../src/lib/wizard/nextjs/templates.js";
import { showCopyPasteInstructions } from "../../../../src/lib/wizard/utils/clack/index.js";

vi.mock("../../../../src/lib/wizard/utils/clack/index.js", async () => ({
  ...(await vi.importActual<object>(
    "../../../../src/lib/wizard/utils/clack/index.js",
  )),
  showCopyPasteInstructions: vi.fn(),
}));

describe("addGenerateMetadataFunction", () => {
  const originalCwd = process.cwd();
  let projectDir: string;
  let appDir: string;

  beforeEach(() => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    projectDir = mkdtempSync(path.join(tmpdir(), "nextjs-wizard-test-"));
    appDir = path.join(projectDir, "src", "app");
    mkdirSync(appDir, { recursive: true });
    process.chdir(projectDir);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(projectDir, { recursive: true });
    vi.mocked(showCopyPasteInstructions).mockClear();
    vi.restoreAllMocks();
  });

  it("creates a root layout with generateMetadata on Next 14", async () => {
    await addGenerateMetadataFunction("14.2.35", true);

    expect(readFileSync(path.join(appDir, "layout.tsx"), "utf8")).toBe(
      getRootLayoutWithGenerateMetadata(true),
    );
  });

  it("shows instructions instead of overwriting an existing root layout on Next 14", async () => {
    writeFileSync(path.join(appDir, "layout.tsx"), "existing");

    await addGenerateMetadataFunction("14.2.35", true);

    expect(readFileSync(path.join(appDir, "layout.tsx"), "utf8")).toBe(
      "existing",
    );
    expect(showCopyPasteInstructions).toHaveBeenCalledOnce();
  });

  it("does nothing on Next 15", async () => {
    await addGenerateMetadataFunction("15.5.29", true);

    expect(existsSync(path.join(appDir, "layout.tsx"))).toBe(false);
    expect(showCopyPasteInstructions).not.toHaveBeenCalled();
  });
});
