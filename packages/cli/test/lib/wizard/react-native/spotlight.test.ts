import { beforeEach, describe, expect, it, vi } from "vitest";
import { WizardExitError } from "../../../../src/lib/errors.js";
import { runReactNativeWizardWithTelemetry } from "../../../../src/lib/wizard/react-native/react-native-wizard.js";
import {
  confirmContinueIfNoOrDirtyGitRepo,
  installPackage,
} from "../../../../src/lib/wizard/utils/clack/index.js";

vi.mock("../../../../src/lib/wizard/utils/clack/index.js", async () => ({
  ...(await vi.importActual<object>(
    "../../../../src/lib/wizard/utils/clack/index.js",
  )),
  confirmContinueIfNoOrDirtyGitRepo: vi.fn(),
  getPackageDotJson: vi
    .fn()
    .mockResolvedValue({ dependencies: { "react-native": "0.76.0" } }),
  ensurePackageIsInstalled: vi.fn(),
  installPackage: vi.fn(),
}));
vi.mock("@clack/prompts", async () => ({
  ...(await vi.importActual<object>("@clack/prompts")),
  confirm: vi.fn().mockResolvedValue(false),
}));

describe("runReactNativeWizardWithTelemetry in Spotlight mode", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  });

  it("exits with code 0 before the git check and before installing the SDK", async () => {
    const run = runReactNativeWizardWithTelemetry({
      telemetryEnabled: false,
      spotlight: true,
    });

    await expect(run).rejects.toBeInstanceOf(WizardExitError);
    await expect(run).rejects.toMatchObject({ exitCode: 0 });
    expect(confirmContinueIfNoOrDirtyGitRepo).not.toHaveBeenCalled();
    expect(installPackage).not.toHaveBeenCalled();
  });
});
