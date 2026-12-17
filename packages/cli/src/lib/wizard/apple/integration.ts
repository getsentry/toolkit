/** `sentry wizard ios`. Its flow loads on demand. */

import type { WizardIntegrationDefinition } from "../utils/types.js";

export const integration = {
  id: "ios",
  label: "iOS",
  platforms: ["apple-ios"],
  run: async (options) => {
    const { runAppleWizard } = await import("./apple-wizard.js");
    await runAppleWizard(options);
  },
} as const satisfies WizardIntegrationDefinition;
