/** `sentry wizard android`. Its flow loads on demand. */

import type { WizardIntegrationDefinition } from "../utils/types.js";

export const integration = {
  id: "android",
  label: "Android",
  platforms: ["android"],
  run: async (options) => {
    const { runAndroidWizard } = await import("./android-wizard.js");
    await runAndroidWizard(options);
  },
} as const satisfies WizardIntegrationDefinition;
