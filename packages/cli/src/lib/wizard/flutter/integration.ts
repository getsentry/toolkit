/** `sentry wizard flutter`. Its flow loads on demand. */

import type { WizardIntegrationDefinition } from "../utils/types.js";

export const integration = {
  id: "flutter",
  label: "Flutter",
  platforms: ["flutter"],
  run: async (options) => {
    const { runFlutterWizard } = await import("./flutter-wizard.js");
    await runFlutterWizard(options);
  },
} as const satisfies WizardIntegrationDefinition;
