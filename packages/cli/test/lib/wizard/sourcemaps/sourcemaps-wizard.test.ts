import { beforeEach, describe, expect, it, vi } from "vitest";

const { configureVitePluginMock } = vi.hoisted(() => ({
  configureVitePluginMock: vi.fn(),
}));

vi.mock("../../../../src/lib/wizard/telemetry.js", () => ({
  Sentry: { setTag: vi.fn() },
  withTelemetry: (_options: unknown, callback: () => unknown) => callback(),
  traceStep: (_name: string, callback: () => unknown) => callback(),
}));

vi.mock("../../../../src/lib/wizard/utils/clack/index.js", async () => ({
  ...(await vi.importActual<
    typeof import("../../../../src/lib/wizard/utils/clack/index.js")
  >("../../../../src/lib/wizard/utils/clack/index.js")),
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
}));

vi.mock("../../../../src/lib/wizard/sourcemaps/utils/other-wizards.js", () => ({
  checkIfMoreSuitableWizardExistsAndAskForRedirect: vi.fn(() =>
    Promise.resolve(undefined),
  ),
}));

vi.mock("../../../../src/lib/wizard/sourcemaps/utils/sdk-version.js", () => ({
  ensureMinimumSdkVersionIsInstalled: vi.fn(() => Promise.resolve()),
}));

vi.mock("../../../../src/lib/wizard/sourcemaps/ci.js", () => ({
  setupCI: vi.fn(() => Promise.resolve()),
}));

vi.mock("../../../../src/lib/wizard/sourcemaps/tools/vite.js", () => ({
  configureVitePlugin: configureVitePluginMock,
}));

import { runSourcemapsWizard } from "../../../../src/lib/wizard/sourcemaps/sourcemaps-wizard.js";

describe("runSourcemapsWizard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("passes forceInstall to the tool setup", async () => {
    await runSourcemapsWizard(
      { telemetryEnabled: false, forceInstall: true },
      "vite",
    );

    expect(configureVitePluginMock).toHaveBeenCalledWith(
      expect.objectContaining({ orgSlug: "org", forceInstall: true }),
    );
  });
});
