import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAppleWizard } from "../../../../src/lib/wizard/apple/apple-wizard.js";
import { Sentry } from "../../../../src/lib/wizard/telemetry.js";
import { setWizardAnswers } from "../../../../src/lib/wizard/utils/answers.js";
import { getOrAskForProjectData } from "../../../../src/lib/wizard/utils/clack/index.js";
import type { WizardProjectData } from "../../../../src/lib/wizard/utils/project-data.js";

vi.mock("../../../../src/lib/wizard/utils/clack/index.js", async () => ({
  ...(await vi.importActual<object>(
    "../../../../src/lib/wizard/utils/clack/index.js",
  )),
  confirmContinueIfNoOrDirtyGitRepo: vi.fn(),
  getOrAskForProjectData: vi.fn(),
}));
vi.mock("../../../../src/lib/wizard/utils/clack/mcp-config.js", () => ({
  offerProjectScopedMcpConfig: vi.fn(),
}));
vi.mock("../../../../src/lib/wizard/apple/check-installed-cli.js", () => ({
  checkInstalledCLI: vi.fn(),
}));

const appleFixturesPath = path.resolve(
  __dirname,
  "../../../fixtures/wizard/apple",
);

const PROJECT_DATA: WizardProjectData = {
  spotlight: false,
  selfHosted: false,
  sentryUrl: "https://sentry.io/",
  authToken: "sntrys_token",
  selectedProject: {
    id: "1",
    slug: "my-app",
    organization: { id: "1", slug: "my-org", name: "My Org" },
    keys: [{ dsn: { public: "https://key@o1.ingest.sentry.io/1" } }],
  },
};

const SUCCESS_MESSAGE = "Sentry was successfully added to your project!";
const NOT_LINKED_WARNING =
  "The wizard couldn't add the Sentry package to the Project target.";

describe("runAppleWizard", () => {
  let projectDir: string;
  let setTag: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    setTag = vi.spyOn(Sentry, "setTag");
    vi.mocked(getOrAskForProjectData).mockResolvedValue(PROJECT_DATA);
    projectDir = mkdtempSync(path.join(tmpdir(), "apple-wizard-test-"));
    setWizardAnswers({ logs: false });
  });

  afterEach(() => {
    rmSync(projectDir, { recursive: true });
    setWizardAnswers({});
    vi.restoreAllMocks();
  });

  function copyFixture(name: string): void {
    cpSync(path.join(appleFixturesPath, name), projectDir, { recursive: true });
  }

  async function runWizard(): Promise<string> {
    await runAppleWizard({ projectDir, telemetryEnabled: false });
    return vi
      .mocked(process.stdout.write)
      .mock.calls.map(([chunk]) => String(chunk))
      .join("");
  }

  function mainAppSource(): string {
    return readFileSync(
      path.join(projectDir, "Sources/MainApp.swift"),
      "utf-8",
    );
  }

  describe("target without a Frameworks build phase", () => {
    it("warns with XcodeGen instructions and doesn't report success", async () => {
      copyFixture("xcodegen-no-frameworks-build-phase");

      const output = await runWizard();

      expect(output).toContain(NOT_LINKED_WARNING);
      expect(output).toContain("project.yml");
      expect(output).toContain(
        "url: https://github.com/getsentry/sentry-cocoa",
      );
      expect(output).toContain("Sentry setup is incomplete");
      expect(output).not.toContain(SUCCESS_MESSAGE);
      expect(setTag).toHaveBeenCalledWith("spm-package-linked", false);
      // The snippet still goes in, so the app works once the package is added.
      expect(mainAppSource()).toContain("import Sentry");
    });

    it("warns with Xcode instructions when there is no project.yml", async () => {
      copyFixture("xcodegen-no-frameworks-build-phase");
      rmSync(path.join(projectDir, "project.yml"));

      const output = await runWizard();

      expect(output).toContain(NOT_LINKED_WARNING);
      expect(output).toContain("File > Add Package Dependencies…");
      expect(output).toContain("https://github.com/getsentry/sentry-cocoa");
      expect(output).not.toContain("project.yml");
      expect(output).toContain("Sentry setup is incomplete");
      expect(output).not.toContain(SUCCESS_MESSAGE);
    });
  });

  it("reports success when the package is linked", async () => {
    copyFixture("spm-swiftui-single-target");

    const output = await runWizard();

    expect(output).toContain(SUCCESS_MESSAGE);
    expect(output).not.toContain(NOT_LINKED_WARNING);
    expect(setTag).toHaveBeenCalledWith("spm-package-linked", true);
    expect(mainAppSource()).toContain("import Sentry");
  });
});
