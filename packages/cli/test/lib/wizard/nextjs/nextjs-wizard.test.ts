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
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import {
  addGenerateMetadataFunction,
  createExamplePage,
} from "../../../../src/lib/wizard/nextjs/nextjs-wizard.js";
import { getRootLayoutWithGenerateMetadata } from "../../../../src/lib/wizard/nextjs/templates.js";
import { showCopyPasteInstructions } from "../../../../src/lib/wizard/utils/clack/index.js";
import type { SentryProjectData } from "../../../../src/lib/wizard/utils/types.js";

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

describe("createExamplePage", () => {
  const originalCwd = process.cwd();
  const project: SentryProjectData = {
    id: "1",
    slug: "test-project",
    organization: { id: "1", slug: "test-org", name: "Test Org" },
    keys: [{ dsn: { public: "https://public@o1.ingest.sentry.io/1" } }],
  };
  let projectDir: string;
  let stdout: MockInstance<typeof process.stdout.write>;

  function readExampleApiRoute(): string {
    return readFileSync(
      path.join(projectDir, "app", "api", "sentry-example-api", "route.ts"),
      "utf8",
    );
  }

  function printedOutput(): string {
    return stdout.mock.calls.map(([chunk]) => String(chunk)).join("");
  }

  beforeEach(() => {
    stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    projectDir = mkdtempSync(path.join(tmpdir(), "nextjs-wizard-test-"));
    mkdirSync(path.join(projectDir, "app"));
    process.chdir(projectDir);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(projectDir, { recursive: true });
    vi.restoreAllMocks();
  });

  it.each([undefined, "latest"])(
    "warns that the example API route needs Next.js 15 when the version is unknown (%s)",
    async (nextVersion) => {
      await createExamplePage(
        false,
        project,
        "https://sentry.io/",
        true,
        nextVersion,
      );

      expect(readExampleApiRoute()).toContain("await connection();");
      expect(printedOutput()).toContain(
        "Could not detect your Next.js version.",
      );
      expect(printedOutput()).toContain(
        'export const dynamic = "force-dynamic";',
      );
    },
  );

  it.each(["14.2.35", "16.4.5"])(
    "does not warn when the version is known (%s)",
    async (nextVersion) => {
      await createExamplePage(
        false,
        project,
        "https://sentry.io/",
        true,
        nextVersion,
      );

      expect(printedOutput()).not.toContain(
        "Could not detect your Next.js version.",
      );
    },
  );
});
