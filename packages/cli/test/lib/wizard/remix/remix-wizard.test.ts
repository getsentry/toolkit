import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  askShouldReduceDataCollectionMock,
  configureVitePluginMock,
  findFileMock,
  getPackageDotJsonMock,
  stopAtStep,
} = vi.hoisted(() => ({
  askShouldReduceDataCollectionMock: vi.fn(),
  configureVitePluginMock: vi.fn(),
  findFileMock: vi.fn(),
  getPackageDotJsonMock: vi.fn(),
  // A test sets `name` to end the wizard when it reaches that step.
  stopAtStep: { name: undefined as string | undefined },
}));

vi.mock("../../../../src/lib/wizard/telemetry.js", () => ({
  Sentry: { setTag: vi.fn() },
  withTelemetry: (_options: unknown, callback: () => unknown) => callback(),
  traceStep: (name: string, callback: () => unknown) => {
    if (name === stopAtStep.name) {
      throw new Error(`stop at ${name}`);
    }
    return callback();
  },
}));

vi.mock("../../../../src/lib/dsn/fs-utils.js", () => ({
  findFile: findFileMock,
}));

vi.mock("../../../../src/lib/wizard/sourcemaps/tools/vite.js", () => ({
  configureVitePlugin: configureVitePluginMock,
}));

vi.mock("../../../../src/lib/wizard/utils/clack/index.js", () => ({
  printWelcome: vi.fn(),
  getPackageDotJson: getPackageDotJsonMock,
  confirmContinueIfNoOrDirtyGitRepo: vi.fn(() => Promise.resolve()),
  ensurePackageIsInstalled: vi.fn(() => Promise.resolve()),
  getOrAskForProjectData: vi.fn(() =>
    Promise.resolve({
      spotlight: false,
      selfHosted: false,
      sentryUrl: "https://sentry.io/",
      authToken: "token",
      selectedProject: {
        id: "1",
        slug: "project",
        organization: { id: "1", slug: "org", name: "Org" },
        keys: [{ dsn: { public: "https://key@sentry.io/1" } }],
      },
    }),
  ),
  printSdkV11MigrationGuideIfOutdated: vi.fn(),
  installPackage: vi.fn(() => Promise.resolve()),
  isUsingTypeScript: vi.fn(() => true),
  featureSelectionPrompt: vi.fn(() =>
    Promise.resolve({ performance: false, replay: false }),
  ),
}));

vi.mock("../../../../src/lib/wizard/utils/data-collection.js", async () => ({
  ...(await vi.importActual<
    typeof import("../../../../src/lib/wizard/utils/data-collection.js")
  >("../../../../src/lib/wizard/utils/data-collection.js")),
  askShouldReduceDataCollection: askShouldReduceDataCollectionMock,
}));

vi.mock("../../../../src/lib/wizard/utils/node-version.js", () => ({
  warnIfNodeVersionUnsupportedBySdkV11: vi.fn(),
}));

import { WizardExitError } from "../../../../src/lib/errors.js";
import { runRemixWizard } from "../../../../src/lib/wizard/remix/remix-wizard.js";
import { clack } from "../../../../src/lib/wizard/utils/clack/prompts.js";

describe("runRemixWizard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stopAtStep.name = undefined;
    // Stop the wizard at the data collection prompt; only reaching it matters.
    askShouldReduceDataCollectionMock.mockRejectedValue(
      new Error("stop at data collection"),
    );
  });

  it.each([undefined, "workspace:*"])(
    "offers to reduce data collection when the installed SDK version is %s",
    async (installedVersion) => {
      getPackageDotJsonMock.mockResolvedValue({
        dependencies: {
          "@remix-run/react": "^2.0.0",
          ...(installedVersion && { "@sentry/remix": installedVersion }),
        },
      });

      await expect(runRemixWizard({ telemetryEnabled: false })).rejects.toThrow(
        "stop at data collection",
      );
      expect(askShouldReduceDataCollectionMock).toHaveBeenCalledTimes(1);
    },
  );

  describe("with a Vite config", () => {
    beforeEach(() => {
      getPackageDotJsonMock.mockResolvedValue({
        dependencies: {
          "@remix-run/react": "^2.0.0",
          "@sentry/remix": "^11.0.0",
        },
      });
      askShouldReduceDataCollectionMock.mockResolvedValue(false);
      findFileMock.mockResolvedValue("/project/vite.config.ts");
      // Stop once the source maps step is done.
      stopAtStep.name = "Instrument root route";
    });

    it("adds the Sentry Vite plugin", async () => {
      await expect(
        runRemixWizard({ telemetryEnabled: false, forceInstall: true }),
      ).rejects.toThrow("stop at Instrument root route");

      expect(configureVitePluginMock).toHaveBeenCalledWith({
        orgSlug: "org",
        projectSlug: "project",
        url: "https://sentry.io/",
        selfHosted: false,
        authToken: "token",
        forceInstall: true,
      });
    });

    it("warns and carries on when the Vite setup fails", async () => {
      configureVitePluginMock.mockRejectedValue(new Error("no config"));
      const warnSpy = vi.spyOn(clack.log, "warn").mockImplementation(() => {});

      await expect(runRemixWizard({ telemetryEnabled: false })).rejects.toThrow(
        "stop at Instrument root route",
      );

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("Could not update vite configuration"),
      );
    });

    it("stops when the Vite setup exits the wizard", async () => {
      const exit = new WizardExitError(0);
      configureVitePluginMock.mockRejectedValue(exit);
      const warnSpy = vi.spyOn(clack.log, "warn").mockImplementation(() => {});

      await expect(runRemixWizard({ telemetryEnabled: false })).rejects.toBe(
        exit,
      );

      expect(warnSpy).not.toHaveBeenCalledWith(
        expect.stringContaining("Could not update vite configuration"),
      );
    });
  });
});
