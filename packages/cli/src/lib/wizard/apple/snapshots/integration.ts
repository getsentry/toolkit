/** `sentry wizard apple-snapshots`. Its flow loads on demand. */

import { isatty } from "node:tty";
import type { WizardIntegrationDefinition } from "../../utils/types.js";

export const integration = {
  id: "apple-snapshots",
  label: "Apple Snapshots",
  platforms: [],
  run: async (options, appleSnapshotsTargets) => {
    const { runAppleSnapshotsWizard } =
      await import("./apple-snapshots-wizard.js");
    // Without a terminal to prompt on, pick the only target or fail with
    // the choices, as the CLI does for auto-login (`isatty(0)`).
    await runAppleSnapshotsWizard({
      ...options,
      ...appleSnapshotsTargets,
      nonInteractive: !isatty(0),
    });
  },
} as const satisfies WizardIntegrationDefinition;
